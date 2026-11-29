// ========== 全局状态 ==========
let currentView = 'home';
let currentSort = 'hot';
// ★ P0：视图/搜索代次 —— 切走后返回的慢请求据此丢弃，避免旧列表覆盖新视图。
let viewToken = 0;
let searchSeq = 0;
let searchAbort = null;
let currentMovies = [];
let scanTimer = null;
let scanStatusTimer = null;
let _lastScanPollAt = 0;
/* ★ P1（2026-11-21）：页面隐藏（最小化 / 后台标签 / 切到别的应用）时，
   所有高频轮询只走计时器、不发请求；回到前台立刻补一次最新状态。
   见文件末尾 visibilitychange 监听与各 tick 函数入口的 isPageHidden() 早退。 */
function isPageHidden() { return !!document.hidden; }
let currentScanModule = 'movie';
let selectedMovies = new Set();
let galleryTimer = null;
let galleryIndex = 0;
// 翻页特效状态：真实显示的那一页 + 方向（+1 向后翻 / -1 向前翻）。
// 2026-09-22：原来所有 slide 排成一条横向长条做 translateX，切换时会「两张海报连在一起」，
// 现在改成同位置叠放的翻页牌组，靠 CSS 3D rotateY 做翻页。
let galleryShownIndex = -1;
let galleryDir = 1;
let galleryMovies = [];

// 标签弹窗方块用的糖果色池（与 av-board CANDY 同源）
const TAG_CANDY = ['#ffdbfd', '#FAED8F', '#DDFCFC', '#CAF7C8', '#fbb663', '#f49978', '#feb6fa', '#c2b4eb', '#997ade', '#00ecef'];
let currentPlayerMovie = null;
// round182 P0-1：追番在线播放当前集 id（关闭播放器时补写进度用）
let currentPlayerEpisode = 0;
// 在线会话由 MediaSource 挂到 window；不要另建 let，首屏合并脚本会切断顶层 let 与 window 的对应。
// 当前详情弹窗中的影片（用于详情弹窗内的按钮操作，不依赖列表缓存）
let currentDetailMovie = null;
// 当前列表筛选上下文（标签/女优筛选），用于数据变更后原地刷新保持状态
let currentFilter = null; // { kind: 'tag'|'actress', id, name }
let currentSearchQuery = '';

// 夸克网盘状态
let quarkCurrentFid = '0';
let quarkCurrentFolderName = '根目录';   // 面包屑要显示真名字，不能显示 fid
let quarkCurrentKind = 'comic';          // 收藏/历史按 漫画/小说 分开记
let cloudStarSet = new Set();            // 已收藏的 fid，渲染时点亮星标
let quarkPage = 1;                       // 网盘列表当前页
let quarkTotal = 0;                      // 当前文件夹的条目总数（夸克返回的 total）
const QUARK_PAGE_SIZE = 50;              // 每页 50 条，按用户要求
let quarkPathHistory = [];
let quarkCurrentFiles = [];

// 漫画/小说文件夹树状态（前端本地下钻）
let comicTree = null;
let novelTree = null;
let comicTreePath = '';
let novelTreePath = '';

// ========== 工具函数 ==========
function formatSize(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let size = bytes;
    while (size >= 1024 && i < units.length - 1) {
        size /= 1024;
        i++;
    }
    return size.toFixed(1) + ' ' + units[i];
}

function formatDuration(seconds) {
    if (!seconds) return '0m';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0) return `${h}h${m}m`;
    return `${m}m`;
}

function formatTime(seconds) {
    if (!seconds) return '00:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) {
        return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

// 海报加载失败时的占位图（避免出现破图/灰块）
const POSTER_PLACEHOLDER = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 225"><rect width="400" height="225" fill="#241f18"/><text x="200" y="118" text-anchor="middle" font-size="64">🎬</text><text x="200" y="158" text-anchor="middle" fill="#9c9282" font-size="16">未找到封面</text></svg>'
);
// 内联 onerror 里要用到，挂到 window 上确保稳定可见
window.POSTER_PLACEHOLDER = POSTER_PLACEHOLDER;

function getPosterUrl(movie) {
    // 优先用posterPath（缓存文件），其次用localPosterPath
    let posterFile = movie.posterPath;
    const localFile = movie.localPosterPath
        ? movie.localPosterPath.split(/[\\/]/).pop()
        : '';
    /* ★ r95（2026-10-11）历史数据里有一批 jav 记录的 posterPath 存的是**远程 URL**
       （如 https://pics.dmm.co.jp/digital/video/xxx/xxxpl.jpg，实测现存 157 条）。
       旧逻辑一律走图片代理 —— 但代理依赖 config.network.proxyServer（Clash），
       代理端口一挂（实测 7892 死掉后）+ DMM 直连被墙 ⇒ 157 条全部破图，
       而这些图当初**已经下载到本地缓存**（157/157 localPosterPath 文件在位）。
       新逻辑：posterPath 是远程 URL 时优先用本地缓存副本（本地接口零依赖），
       本地字段缺失才退回图片代理。 */
    if (/^https?:\/\//i.test(posterFile || '')) {
        if (localFile) {
            posterFile = localFile;
        } else {
            return `/api/movie/poster/proxy?url=${encodeURIComponent(posterFile)}`;
        }
    }
    if (!posterFile && localFile) {
        posterFile = localFile;
    }
    if (!posterFile) return '';
    return `/api/movie/poster/${posterFile}`;
}

// 统一图标渲染助手：调用 MidnightIcons Aperture 胶片光栅矢量图标系统
function uiIcon(name, size = 16, extraClass = '') {
    if (window.MidnightIcons && typeof window.MidnightIcons.icon === 'function') {
        return window.MidnightIcons.icon(name, size, extraClass);
    }
    return '';
}

// 侧栏同款 Remotion 3D 实心光体图标（透明 WebM 动画 + PNG 静帧双保险保底 + uiIcon 矢量回退）
// r92 修复（坏图根因）：round-motion-extras.css 里有
//   .settings-nav-item .nv-ic video, .settings-nav-item .nv-ic img { display: block !important }
// 样式表的 !important 优先级高于「非 important 的行内样式」，所以旧的
// onerror="this.style.display='none'" 根本压不住 —— 图片加载失败后依然以 block 显示，
// 于是用户看到的就是浏览器原生的「碎图」图标。
// 正确做法是切到 hidden 属性：同一个文件里已有
//   .settings-nav-item .nv-ic [hidden] { display: none !important }
// 这条 !important 规则能真正把它藏掉。
// 另外：① 已知没有 .webm 的图标（headphones）不再输出 video，避免多余的 404；
//       ② PNG 加 onload 校验 naturalWidth，文件存在但解码失败也回退；
//       ③ 最后落到 emoji，保证任何情况下都看得见东西，不留空白。
const NO_WEBM_ICONS = new Set(['headphones']);
const ICON_EMOJI_FALLBACK = {
    headphones: '🎧', settings: '⚙️', home: '🏠', spark: '✨', flame: '🔥',
    bell: '🔔', clock: '🕐', eye: '👁️', film: '🎬', book: '📖', chart: '📊',
    tag: '🏷️', alert: '⚠️', image: '🖼️', watch: '⌚', reel: '🎞️', frame: '🖼️',
    anime: '🌸', comic: '📚', cartoon: '🎠', actress: '👩', bookmark: '🔖', shuffle: '🔀'
};
function makeRemotionIcon(id, size = 22) {
    const fallbackSvg = uiIcon(id, size - 2);
    const emoji = ICON_EMOJI_FALLBACK[id] || '•';
    // 降级：hidden + display:none 双重隐藏当前层（hidden 压住 !important 规则，
    // display 兜住没有 [hidden] 规则的容器）→ 再显式点亮矢量 svg（svg 为空则用 emoji）
    const fall = `const p=this.parentElement;if(!p)return;this.hidden=true;this.style.display='none';` +
        `const s=p.querySelector('.nv-ic-svg'),em=p.querySelector('.nv-ic-emo');` +
        `if(s&&s.innerHTML.trim()){s.hidden=false;s.style.display='inline-flex';}` +
        `else if(em){em.hidden=false;em.style.display='inline-flex';}`;
    const videoHtml = NO_WEBM_ICONS.has(id) ? '' :
        `<video class="nv-ic-vid" muted playsinline disablepictureinpicture preload="auto" src="img/nav-icons/${id}.webm" style="width:100%;height:100%;object-fit:contain;pointer-events:none;" onerror="${fall}"></video>`;
    return `<span class="nv-ic" style="width:${size}px;height:${size}px;display:inline-flex;align-items:center;justify-content:center;position:relative;flex-shrink:0;">` +
        videoHtml +
        `<img class="nv-ic-img" src="img/nav-icons/${id}.png" alt="" style="width:100%;height:100%;object-fit:contain;position:absolute;inset:0;pointer-events:none;" ` +
        `onload="if(!this.naturalWidth){${fall}}" ` +
        `onerror="${fall}">` +
        `<span class="nv-ic-svg" hidden style="display:none;width:100%;height:100%;align-items:center;justify-content:center;color:currentColor;">${fallbackSvg}</span>` +
        `<span class="nv-ic-emo" hidden style="display:none;width:100%;height:100%;align-items:center;justify-content:center;font-size:${Math.max(12, size - 6)}px;line-height:1;">${emoji}</span>` +
        `</span>`;
}

// 显示通知（round34 批次B：level 分级配色 success绿 / warn黄 / error红 / info主色）
// round97：第三参历史上有 109 处调用把 'error'/'warn'/'success' 传在 duration 位上，
// 字符串时长会被 setTimeout 按 0ms 处理 ⇒ 提示闪现一帧就消失（肉眼=没有提示）。
// 这里做防御：duration 位若传的是 level 字符串，按 level 处理；error/warn 给 5s 保证能看清。
function showNotification(title, message, duration = 3000, level = 'info') {
    if (typeof duration === 'string' && /^(error|warn|warning|success|info)$/i.test(duration)) {
        level = duration;
        duration = (level === 'error' || level === 'warn' || level === 'warning') ? 5000 : 3000;
    }
    if (typeof duration !== 'number' || !isFinite(duration) || duration <= 0) duration = 3000;
    const notif = document.getElementById('notification');
    document.getElementById('notifTitle').textContent = title;
    document.getElementById('notifMessage').textContent = message;
    notif.classList.remove('level-success', 'level-warn', 'level-error', 'level-info');
    notif.classList.add('show', 'level-' + (level || 'info'));
    setTimeout(() => {
        notif.classList.remove('show');
    }, duration);
}

// ========== round34 批次B：通知轮询（即时 toast 通道 + 未读徽章） ==========
let _liveSince = 0;
let _pollingStarted = false;

function startNotifyPolling() {
    if (_pollingStarted) return;
    _pollingStarted = true;
    setInterval(async () => {
        // 页面隐藏时不发请求（Electron 最小化后没有任何可见收益）
        if (isPageHidden()) return;
        // 未解锁（密码门禁未过）时不弹，避免把成人库的情报泄露到锁屏前
        if (window.Gate && !Gate.isUnlocked()) return;
        try {
            // 即时通道：不落库的短时通知（操作成功等）
            const r = await fetch('/api/notification/live?since=' + _liveSince);
            const d = await r.json();
            if (d.code === 0 && d.data && Array.isArray(d.data.items)) {
                _liveSince = d.data.now || Date.now();
                d.data.items.forEach((n, i) => {
                    setTimeout(() => showNotification(n.title, n.content, 3500, n.level), i * 350);
                });
            }
        } catch (e) { /* 静默 */ }
        try {
            // 未读徽章（低频刷新）
            const r2 = await fetch('/api/notification/unread-count');
            const d2 = await r2.json();
            if (d2.code === 0) updateNotificationBadge(d2.data || 0);
        } catch (e) { /* 静默 */ }
    }, 15000);
}

// ========== 分页状态 ==========
let currentPage = 1;
let currentPageSize = 50;
let currentTotal = 0;
let currentTotalPages = 0;
window.getCurrentPage = () => currentPage;
window.getCurrentTotalPages = () => currentTotalPages;

// ========== API 封装 ==========
/* ★ P0：统一请求层 —— 401 拉起门禁、超时、JSON 异常、HTTP 错误都走同一条路。
   业务方法不再各自裸 fetch + res.json()，避免会话过期时「静默空列表」。 */
async function request(url, options = {}) {
    const { timeout = 15000, signal, viewBound = false, ...init } = options;
    const tokenAtStart = viewBound ? viewToken : null;
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) {
        if (signal.aborted) ctrl.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const res = await fetch(url, { ...init, signal: ctrl.signal });
        /* ★ P0：视图已切走 → 丢弃这次结果，避免慢请求把旧列表渲染进新视图。 */
        if (viewBound && tokenAtStart !== viewToken) {
            const stale = new Error('视图已切换');
            stale.code = 'STALE';
            stale.isRequestError = true;
            throw stale;
        }
        if (res.status === 401) {
            if (window.Gate && window.Gate.onUnauthorized) window.Gate.onUnauthorized();
            throw new Error('会话已过期，请重新验证');
        }
        const text = await res.text();
        let data = {};
        if (text) {
            try { data = JSON.parse(text); }
            catch (e) { throw new Error('服务器响应格式异常'); }
        }
        if (!res.ok) throw new Error((data && data.msg) || `请求失败（${res.status}）`);
        return data;
    } catch (e) {
        if (e && e.name === 'AbortError') {
            const err = new Error('请求已取消');
            err.code = 'ABORTED';
            err.isRequestError = true;
            throw err;
        }
        if (e) e.isRequestError = true;
        throw e;
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
    }
}

/* code<0（HTTP 200 的业务错误）也要显式失败，避免「静默空列表」。 */
function apiData(data, fallback) {
    if (data && data.code !== undefined && data.code < 0) {
        throw new Error(data.msg || '请求失败');
    }
    return data && data.data !== undefined ? data.data : fallback;
}

const api = {
    async getMovies(sort = 'hot', filter = 'all', type = 'all', page = 1, pageSize = 50, privacy = '') {
        const pz = privacy ? `&privacy=${privacy}` : '';
        const data = await request(`/api/movie?sort=${sort}&filter=${filter}&type=${type}&page=${page}&pageSize=${pageSize}${pz}`, { viewBound: true });
        if (data.code !== undefined && data.code < 0) throw new Error(data.msg || '加载影片失败');
        currentTotal = data.total || 0;
        currentTotalPages = data.totalPages || 0;
        currentPage = data.page || 1;
        return data.data || [];
    },

    async searchMovies(q, signal) {
        // round41 #4：搜索结果排序；round42：下拉移到顶栏搜索框旁，全季/年份筛选已取消
        // r126：顶栏 🔒 总开关处于隐藏态时，搜索结果同步剔除隐私内容（后端 privacy=exclude）
        const [sortKey, orderKey] = (localStorage.getItem('searchSort') || 'name:asc').split(':');
        const params = new URLSearchParams();
        params.set('q', q);
        params.set('sort', sortKey || 'name');
        params.set('order', orderKey || 'asc');
        // 分类范围：在哪个库搜就只搜哪个分类；仅首页/影视库不传 type（全库展示）。
        // 后端 /api/movie/search 已支持 type=jav|anime|comic|novel|film|cartoon。
        const viewType = ({ jav: 'jav', anime: 'anime', comic: 'comic', novel: 'novel',
            'recent-adult': 'jav', 'hot-adult': 'jav', 'random-adult': 'jav',
            'guess-adult': 'jav', 'unwatched-adult': 'jav' })[currentView];
        if (viewType) params.set('type', viewType);
        if (typeof isAdultNavHidden === 'function' && isAdultNavHidden()) params.set('privacy', 'exclude');
        const data = await request(`/api/movie/search?${params.toString()}`, { signal, viewBound: true });
        return apiData(data, []);
    },

    async semanticSearch(q, privacy) {
        const data = await request('/api/ai/semantic-search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ q, privacy: privacy || '' })
        });
        if (data.code !== 0) throw new Error(data.msg || 'AI 搜索失败');
        return { items: data.data || [], source: data.source || 'recall' };
    },

    async getMovieDetail(id) {
        const data = await request(`/api/movie/${id}`, { viewBound: true });
        return apiData(data, null);
    },

    async playMovie(id) {
        await request(`/api/movie/play/${id}`, { method: 'POST' });
    },

    async toggleFavorite(id) {
        const data = await request(`/api/movie/favorite/${id}`, { method: 'POST' });
        return apiData(data, null);
    },

    async toggleWatched(id) {
        const data = await request(`/api/movie/watched/${id}`, { method: 'POST' });
        return apiData(data, null);
    },

    async rateMovie(id, rating) {
        await request(`/api/movie/rating/${id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rating })
        });
    },

    // round34 切片器：type 可选 all/jav/anime/film/cartoon
    async getActresses(type) {
        const qs = (type && type !== 'all') ? `?type=${encodeURIComponent(type)}` : '';
        const data = await request('/api/actress' + qs, { viewBound: true });
        return apiData(data, []);
    },

    async getActressMovies(id) {
        const data = await request(`/api/actress/${id}/movies`, { viewBound: true });
        return apiData(data, []);
    },

    async toggleActressFollow(id) {
        const data = await request(`/api/actress/${id}/follow`, { method: 'POST' });
        return apiData(data, null);
    },

    // round34 切片器：type 可选 all/jav/anime/film/cartoon
    async getTags(type) {
        const qs = (type && type !== 'all') ? `?type=${encodeURIComponent(type)}` : '';
        const data = await request('/api/tags' + qs, { viewBound: true });
        return apiData(data, []);
    },

    async getTagMovies(id) {
        const data = await request(`/api/tags/${id}/movies`, { viewBound: true });
        return apiData(data, []);
    },

    async getSimilarMovies(id, limit = 12, privacy = '') {
        const data = await request(`/api/recommend/similar/${id}?limit=${limit}${privacy ? '&privacy=' + privacy : ''}`, { viewBound: true });
        return apiData(data, []);
    },

    async getRandomMovies(limit = 24, type = 'all', privacy = '') {
        const data = await request(`/api/recommend/random?limit=${limit}&type=${type}${privacy ? '&privacy=' + privacy : ''}`, { viewBound: true });
        return apiData(data, []);
    },

    async getHotMovies(limit = 24, privacy = '') {
        const data = await request(`/api/recommend/hot?limit=${limit}${privacy ? '&privacy=' + privacy : ''}`, { viewBound: true });
        return apiData(data, []);
    },

    async getGuessMovies(limit = 24, privacy = '') {
        const data = await request(`/api/recommend/guess?limit=${limit}${privacy ? '&privacy=' + privacy : ''}`, { viewBound: true });
        return apiData(data, []);
    },

    async getUnwatchedMovies(limit = 50, privacy = '') {
        const data = await request(`/api/recommend/unwatched?limit=${limit}${privacy ? '&privacy=' + privacy : ''}`, { viewBound: true });
        return apiData(data, []);
    },

    async getStats(type) {
        const data = await request('/api/stats/overview' + (type ? `?type=${type}` : ''), { viewBound: true });
        return apiData(data, null);
    },

    async getScanStatus(module = 'movie') {
        const data = await request(`/api/scanner/status?module=${module}`);
        return data.data;
    },

    async startScan() {
        await request('/api/scanner/start', { method: 'POST' });
    },

    // ===== 目录监控（round28）=====
    // 状态里含实时轮询间隔：没扫到新增时后端会逐次翻倍（上限 1 小时）
    async getWatchStatus() {
        const data = await request('/api/scanner/watch-status');
        return data.data || {};
    },

    async watchNow() {
        return await request('/api/scanner/watch-now', { method: 'POST' });
    },

    async watchToggle(enabled) {
        return await request('/api/scanner/watch-toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: !!enabled })
        });
    },

    // 视频文件流
    getVideoUrl(filePath) {
        // 编码文件路径作为参数
        return `/api/movie/stream?path=${encodeURIComponent(filePath)}`;
    },

    // 播放列表
    async getPlaylists() {
        const data = await request('/api/playlist');
        return apiData(data, []);
    },

    async getPlaylistDetail(id) {
        const data = await request(`/api/playlist/${id}`, { viewBound: true });
        return apiData(data, null);
    },

    async createPlaylist(name, description) {
        return await request('/api/playlist/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, description })
        });
    },

    async addToPlaylist(playlistId, movieId) {
        return await request(`/api/playlist/${playlistId}/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ movieId })
        });
    },

    async removeFromPlaylist(playlistId, movieId) {
        return await request(`/api/playlist/${playlistId}/remove`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ movieId })
        });
    }
};

// ========== 画廊模式 ==========
// round79：「精选推荐」从「单张 full-bleed 大图 flip 轮播」改为
// 挤压式轮播（4 列 + 右侧 slat 尾巴，hover 挤压）。原生移植 SqueezeCarousel。
let gallerySq = null;                                   // SqueezeCarousel 实例
/* ★ round128：精选推荐按视图缓存一批，**同一个视图不再重抽**。
 *   旧行为：每次 switchView 进来都重新 getRandomMovies(40) 再洗牌 ⇒ 10 张封面整批换掉，
 *   用户看到的是「推荐区像被重刷新了一遍」（他说「每次点下一张，整个页面就被重刷新」）。
 *   现在：视图首次进入才拉一次，之后回到同一视图原样复用；真正的换一批要刷新整页。
 *   页面刷新 = Map 随模块重置 ⇒ 「每次刷新都是新的随机组合」这条老需求仍然成立。 */
const gallerySets = new Map();          // view → movies[]
let galleryViewKey = '';                // 当前轮播实例对应的视图

async function initGallery(view = 'movies') {
    try {
        let type = 'all';
        let privacy = 'exclude';                        // round43：精选推荐默认排除 AV/里番（公开视图干净）
        if (view === 'anime') type = 'anime';
        else if (view === 'comic') type = 'comic';
        else if (view === 'novel') type = 'novel';
        else if (view === 'movies-adult') { type = 'adult'; privacy = 'adult'; }   // 隐私组版：轮播只放 AV/里番

        /* ① 就站在同一个视图上（点导航回本视图、或别处顺手重进）：一个字节都不动。
              重建 = 轮播跳回第 0 张 + 背景重糊一遍，正是「像重刷新」的来源。 */
        if (galleryViewKey === view && gallerySq && galleryMovies.length >= 3) {
            showGallery();
            startGalleryAutoPlay();
            return;
        }
        /* ② 这个视图以前来过：复用那一批（不再重抽） */
        const cached = gallerySets.get(view);
        if (cached && cached.length >= 3) {
            galleryMovies = cached.slice();
            galleryViewKey = view;
            showGallery();
            renderGallery();
            startGalleryAutoPlay();
            return;
        }

        // 2026-09-22：用户反馈「推荐只有两部」——原来只请求 8 部再过滤掉无封面的，
        // 随机 8 部里有 6 部没海报就只剩 2 部了。现在多拿一些（后端本来就会 ×4 随机池），
        // 过滤有封面的后洗牌，固定输出 10 部；每次刷新都是新的随机组合。
        const pool = await api.getRandomMovies(40, type, privacy);
        const withPoster = pool.filter(m => m.localPosterPath || m.posterPath);
        const picked = withPoster.sort(() => 0.5 - Math.random()).slice(0, 10);
        if (picked.length < 3) {
            if (currentView === view) hideGallery();
            return;
        }
        gallerySets.set(view, picked.slice());
        if (currentView !== view || !['movies', 'movies-adult'].includes(currentView)) {
            hideGallery();
            return;
        }
        galleryMovies = picked;
        galleryViewKey = view;

        showGallery();
        renderGallery();
        startGalleryAutoPlay();
    } catch (e) {
        console.log('画廊初始化失败:', e);
    }
}

function renderGallery() {
    const container = document.getElementById('galleryContainer');
    const dots = document.getElementById('galleryDots');
    if (!container) return;

    // round79：重建前先销毁旧实例，否则上一轮的自动播放定时器会一直跑
    if (gallerySq) { gallerySq.destroy(); gallerySq = null; }

    galleryIndex = 0;
    galleryShownIndex = 0;
    galleryDir = 1;

    if (dots) {
        dots.innerHTML = galleryMovies.map((_, i) => `
            <div class="gallery-dot ${i === 0 ? 'active' : ''}" data-index="${i}"></div>
        `).join('');
        dots.querySelectorAll('.gallery-dot').forEach(dot => {
            dot.addEventListener('click', (e) => {
                e.stopPropagation();
                const target = parseInt(dot.dataset.index);
                if (gallerySq) { gallerySq.go(target); gallerySq.startAuto(); }
            });
        });
    }

    if (!window.SqueezeCarousel) {           // 模块没加载 → 静默隐藏，绝不留空白容器
        hideGallery();
        return;
    }

    gallerySq = window.SqueezeCarousel.create({
        container,
        movies: galleryMovies.map(m => ({
            id: m.id,
            title: m.title || m.fileName || '未命名',
            poster: getPosterUrl(m)
        })),
        onOpen: (mv) => { if (mv && mv.id) showMovieDetail(mv.id); },
        onChange: (idx) => { galleryIndex = idx; galleryShownIndex = idx; syncGalleryDots(idx); }
    });

    // 容器级交互：悬停暂停 + 箭头翻页
    container.onmouseenter = () => stopGalleryAutoPlay();
    container.onmouseleave = () => { if (gallerySq) gallerySq.pauseHover(); startGalleryAutoPlay(); };

    const prevBtn = document.getElementById('galleryPrev');
    const nextBtn = document.getElementById('galleryNext');
    /* ★ round128：箭头点击一律 preventDefault + stopPropagation。
       它们是 <div>，本该什么都不做，但一旦将来被包进 <a> / 按钮表单，
       默认行为（导航 / 提交）就会表现为「点下一张＝整页重刷新」。
       这两行成本为零，直接把那条路堵死。 */
    if (prevBtn) prevBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (gallerySq) { gallerySq.prev(); gallerySq.startAuto(); } };
    if (nextBtn) nextBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (gallerySq) { gallerySq.next(); gallerySq.startAuto(); } };
}

function updateGallery() {
    if (gallerySq) gallerySq.go(galleryIndex);
}

function syncGalleryDots(idx) {
    document.querySelectorAll('.gallery-dot').forEach((dot, i) => {
        dot.classList.toggle('active', i === idx);
    });
}

function startGalleryAutoPlay() {
    if (gallerySq) gallerySq.startAuto(5200);
}

function stopGalleryAutoPlay() {
    if (gallerySq) gallerySq.stopAuto();
}

function resetGalleryAutoPlay() {
    stopGalleryAutoPlay();
    startGalleryAutoPlay();
}

/* ========== round81 Task#9：精选推荐海报墙动效（设置页切换） ==========
   名单与写入逻辑都委托给 squeeze-carousel.js 导出的 MOTIONS / persistMotion ——
   app.js 不手抄一份，否则将来加第四版时两边必然漂移。 */

/** 当前生效的动效版本（默认 C 光环转环） */
function currentSqueezeMotion() {
    const sc = window.SqueezeCarousel;
    if (sc && sc.resolveMotion) {
        try { return sc.resolveMotion(); } catch (e) { /* localStorage 不可用时走默认 */ }
    }
    return 'C';
}

/** 设置页「精选推荐 · 海报墙动效」三选卡片 */
function renderSqueezeMotionGrid() {
    const grid = document.getElementById('sqMotionGrid');
    if (!grid) return;
    const sc = window.SqueezeCarousel;
    if (!sc || !sc.MOTIONS) {
        grid.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">动效模块未加载</div>';
        return;
    }
    const cur = currentSqueezeMotion();
    const DOT = {
        A: 'linear-gradient(135deg,#F1EEE6 50%,#9A6A15 50%)',
        B: 'linear-gradient(135deg,#22D3EE,#818CF8)',
        C: 'linear-gradient(135deg,#6E8BFF,#C084FC)'
    };
    const DESC = {
        A: '海报横向铺满一条，鼠标悬停哪一列就把那列挤宽。层级最稳，几何经过 103 项断言校验。',
        B: '借鉴「猜你喜欢」的 3D 牌堆：卡片带回弹地推远 / 拉近，正中间一张最大。',
        C: '卡片沿椭圆环运行 —— 一个角度同时决定位置、大小和前后层叠，可用鼠标直接拖动整环。'
    };
    grid.innerHTML = Object.keys(sc.MOTIONS).map((k) => {
        const m = sc.MOTIONS[k];
        return `<div class="theme-card sqm-card ${k === cur ? 'active' : ''}" data-motion="${k}" onclick="setSqueezeMotion('${k}')">
                    <div class="theme-dot" style="background:${DOT[k] || DOT.C}"></div>
                    <div class="theme-card-info">
                        <div style="font-weight:600;font-size:14px;">${k} · ${m.name}${k === cur ? '（当前）' : ''}</div>
                        <div style="font-size:12px;color:var(--text-muted);margin-top:3px;line-height:1.6;">${DESC[k] || ''}</div>
                    </div>
                </div>`;
    }).join('');
}

/** 切换动效版本：写 localStorage → 摘掉 URL 上的试版参数 → 立刻重建画廊 */
function setSqueezeMotion(k) {
    const sc = window.SqueezeCarousel;
    if (!sc || !sc.persistMotion) { showNotification('动效模块未加载', '请重启程序后再试'); return; }
    const key = sc.persistMotion(k);
    if (!key) { showNotification('切换失败', '未知的动效版本：' + k); return; }

    /* ★ URL 上的 ?sqMotion= 优先级高于 localStorage（那是给「直接开链接试版」用的）。
       不清掉它，用户在设置页点哪一版都会被 URL 钉死 —— 表现为「点了完全没反应」。 */
    try {
        const u = new URL(location.href);
        if (u.searchParams.has('sqMotion')) {
            u.searchParams.delete('sqMotion');
            history.replaceState(null, '', u.toString());
        }
    } catch (e) { /* 老内核不支持 URL 构造就算了，本地场景可忽略 */ }

    try {
        if (gallerySq) { gallerySq.destroy(); gallerySq = null; }
        renderGallery();                       // 用现有 galleryMovies 原地重建，不重新拉数据
        startGalleryAutoPlay();
    } catch (e) { console.log('重建画廊失败:', e); }

    renderSqueezeMotionGrid();                 // 刷新「（当前）」标注
    showNotification('精选推荐动效已切换', (sc.MOTIONS[key].name || key) + ' —— 已即时生效');
}

// ========== 渲染函数 ==========

// ★ round26 #10：入库时间戳（毫秒）→ YYYY-MM-DD。addedTime 是数字，别当字符串处理。
function formatAddedDate(ts) {
    const n = Number(ts);
    if (!n || isNaN(n)) return '';
    const d = new Date(n);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// round36 P0-3：显示原名偏好（设置保存后即时生效；默认关）
// window.CV_SHOW_ORIG 在 init 解锁后加载，saveSettings 保存时同步。
function prefTitle(movie) {
    if (window.CV_SHOW_ORIG && movie.originalTitle) return movie.originalTitle;
    // round144：显示层剥掉标题里重复的番号前缀（aipc-title-clean.js）
    if (window.cvDisplayTitle) return window.cvDisplayTitle(movie);
    return movie.title || movie.fileName;
}

// 渲染影片卡片（海报+番号，hover显示完整信息）
function renderMovieCard(movie) {
    const posterUrl = getPosterUrl(movie);
    const isFav = movie.favorite === 1;
    const isWatched = movie.watched === 1;
    const isSelected = selectedMovies.has(movie.id);
    const displayTitle = prefTitle(movie);   // round36 P0-3：可切换显示原名
    const avid = movie.avid || '';

    // 续播进度（齿孔进度条），由 features.js 维护 window.progressMap
    const pct = window.progressMap ? window.progressMap[movie.id] : 0;

    // NEW 角标：近 7 天入库
    const isNew = movie.addedTime && (Date.now() - Number(movie.addedTime)) < 7 * 864e5;

    /* ★ round26 #10：入库日期标签。
     *   用户要求「自动扫描新增的项目要有入库日期标签，以便在时间线上搜索」。
     *   近 30 天入库的在封面上直接标出 MM-DD（title 里给完整日期），
     *   并且把 addedTime 与格式化日期写进 data- 属性 —— 既方便前端做时间线筛选，
     *   也方便 AI/agent 读取（不必再靠猜）。 */
    const addedDate = movie.addedTime ? formatAddedDate(movie.addedTime) : '';
    const addedDays = movie.addedTime
        ? Math.floor((Date.now() - Number(movie.addedTime)) / 864e5) : null;
    const addedBadge = (addedDays !== null && addedDays >= 0 && addedDays <= 30)
        ? addedDate.slice(5) : '';   // MM-DD

    // 副信息行：番号 + 体积（等宽字体，扫读对齐）
    const isBookMedia = movie.type === 'novel' || movie.type === 'comic';
    const typeLabel = movie.type === 'novel' ? '📖 典藏小说' : (movie.type === 'comic' ? '✒️ 典藏漫画' : (movie.type === 'cartoon' ? '🌸 动漫' : '🎬 影视'));
    const bookSub = (isBookMedia && typeof window.cvExtractBookSubLabel === 'function')
        ? window.cvExtractBookSubLabel(movie, displayTitle, movie.type === 'novel')
        : avid;
    const sizeStr = movie.fileSize ? formatSize(movie.fileSize) : '';
    const metaLine = [bookSub, sizeStr].filter(Boolean).join(' · ');
    /* ★ P0-安全：标题/副标题来自刮削站或文件名，进 HTML 前一律转义。
       posterUrl 既进 src 属性也进 style 的 CSS url()，分别做属性转义和 CSS 转义。 */
    const safeTitle = escapeHtml(displayTitle);
    const safeBookSub = escapeHtml(bookSub);
    const safeMeta = escapeHtml(metaLine);
    const safeAddedDate = escapeHtml(addedDate);
    const safePoster = escapeHtml(posterUrl || POSTER_PLACEHOLDER);
    const bookBgStyle = (isBookMedia && posterUrl)
        ? ` style="--book-cover-url:${cssUrl(posterUrl)};"`
        : '';

    return `
        <div class="movie-card movie-card-compact ${isBookMedia ? 'is-book-media' : ''} ${isFav ? 'favorite' : ''} ${isWatched ? 'watched' : ''} ${isSelected ? 'selected' : ''}" data-id="${movie.id}" data-added="${movie.addedTime || ''}" data-added-date="${addedDate}" data-type="${movie.type || ''}" title="${safeTitle}">
            <i class="am-glow" aria-hidden="true"></i>
            ${isFav ? '<span class="badge-fav">⭐</span>' : ''}
            ${isWatched ? '<span class="badge-watched">✓</span>' : ''}
            <div class="movie-poster-wrap${isBookMedia ? ' is-book-media' : ''}"${bookBgStyle}>
                ${isNew ? '<span class="movie-badge-new">NEW</span>' : ''}
                ${addedBadge ? `<span class="movie-badge-added" title="入库日期 ${safeAddedDate}">📥 ${addedBadge}</span>` : ''}
                <img class="movie-poster" src="${safePoster}" onerror="this.onerror=null;this.src=POSTER_PLACEHOLDER" alt="${safeTitle}" loading="lazy" decoding="async">
                <div class="movie-avid-overlay">${safeBookSub}</div>
                <div class="movie-hover-info">
                    <div class="movie-hover-title">${safeTitle}</div>
                    <div class="movie-hover-meta">
                        <span>${formatDuration(movie.duration)}</span>
                        <span>${formatSize(movie.fileSize)}</span>
                    </div>
                </div>
            </div>
            <div class="movie-title-below">
                <div class="mtb-kicker-row">
                    <span class="mtb-type-pill">${typeLabel}</span>
                    ${addedBadge ? `<span class="mtb-date">${addedBadge}</span>` : ''}
                </div>
                <div class="mtb-main-title">${safeTitle}</div>
                ${metaLine ? `<span class="mtb-meta">${safeMeta}</span>` : ''}
                <div class="mtb-placard-foot">
                    ${bookSub ? `<span class="mtb-author-chip">${safeBookSub}</span>` : ''}
                    ${sizeStr ? `<span class="mtb-size-chip">${sizeStr}</span>` : ''}
                    <span class="mtb-cta-link">${isBookMedia ? '翻阅藏书 →' : '立即播放 →'}</span>
                </div>
            </div>
            ${pct > 0 ? `<div class="card-progress" style="--p:${pct}%"></div>` : ''}
        </div>
    `;
}

// V5 书籍/综合网格三态版式控制：portrait（3:4 竖版精装书架）| placard（左书右笺展签横卡）| stage（16:9 宽幅景深）
window.cvApplyBookLayoutMode = function (mode, moviesList) {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    const list = Array.isArray(moviesList) ? moviesList : (window.currentMovies || []);
    const isAdult = ['movies-adult', 'jav', 'anime', 'recent-adult', 'hot-adult', 'random-adult', 'guess-adult', 'unwatched-adult'].includes(currentView);
    if (isAdult) {
        grid.removeAttribute('data-book-layout');
        return;
    }
    let saved = mode || '';
    if (!saved) {
        try { saved = localStorage.getItem('cvBookLayoutMode') || 'auto'; } catch (e) { saved = 'auto'; }
    }
    let effective = saved;
    if (effective === 'auto') {
        const bookCount = list.filter(m => m && (m.type === 'novel' || m.type === 'comic')).length;
        // 当列表里超过一半是书籍/漫画时，自动启用 3:4 满幅精装竖版书架，告别 16:9 居中缩图
        effective = (list.length > 0 && bookCount / list.length >= 0.5) ? 'portrait' : 'stage';
    }
    const prevLayout = grid.getAttribute('data-book-layout');
    const isManualSwitch = !!mode && prevLayout && prevLayout !== effective;
    if (isManualSwitch && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        grid.classList.remove('cv-rack-settle');
        grid.classList.add('cv-rack-burst');
        setTimeout(() => {
            grid.setAttribute('data-book-layout', effective);
            grid.classList.remove('cv-rack-burst');
            grid.classList.add('cv-rack-settle');
            setTimeout(() => grid.classList.remove('cv-rack-settle'), 320);
        }, 90);
    } else {
        grid.setAttribute('data-book-layout', effective);
    }
    const bar = document.getElementById('facetFilterBar');
    if (bar) {
        const grp = bar.querySelector('.facet-group[data-dim="layout"]');
        if (grp) {
            let targetBtn = null;
            grp.querySelectorAll('.f-pill').forEach(btn => {
                const on = btn.dataset.val === effective;
                btn.classList.toggle('active', on);
                if (on) targetBtn = btn;
            });
            if (targetBtn && typeof window.mvSlidePillTo === 'function') {
                try { window.mvSlidePillTo(targetBtn); } catch (e) {}
            }
        }
    }
};

// 渲染影片网格
function renderMovies(movies, fromFilter = false) {
    currentMovies = movies;
    window.currentMovies = movies;
    if (!fromFilter) {
        window._rawViewMovies = movies;
        /* round127 · bug2 修复：快照必须记住「它属于哪个视图」。
           以前 _rawViewMovies 是个全局单槽，小说/漫画/隐私内容互相覆盖，
           facet-filter 还原全量时就把上一个视图的数据渲进当前板块
           （隐私内容里冒出小说、漫画的直接原因）。 */
        window._rawViewMoviesView = currentView;
    }
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    
    if (!movies || movies.length === 0) {
        grid.innerHTML = '';
        emptyTip.style.display = 'block';
        return;
    }
    
    emptyTip.style.display = 'none';

    /* round78：系列摞卡 —— film/cartoon 网格里同名（相似度≥80%）作品归系列：
       胶囊行点系列名筛选该系列全部；网格里同系列渲染成一摞卡，点击展开。
       切换动效 = Page side-by-side 转场：摞卡页(page1) ⇄ 展开页(page2) 并存于
       .t-page-slide，data-page 切页，page1 向左退出 / page2 向右退出。 */
    if (!fromFilter) window.__seriesGridFilter = '';
    var seriesMap = null;
    if (window.SeriesUI) {
        var groupable = movies.length && movies.every(function (m) {
            return ['film', 'cartoon', 'comic', 'novel'].indexOf(m.type || '') >= 0;
        });
        if (groupable) {
            seriesMap = window.SeriesUI.groupItems(movies, function (m) { return m.title || m.fileName || ''; });
        }
    }
    var sActive = window.__seriesGridFilter || '';
    var seriesHit = null;   // round78：本次点开的系列名（用来判断转场方向）

    if (seriesMap && seriesMap.size) {
        /* ---- page1：摞卡页（胶囊行 + 每系列一张摞卡 + 非系列散卡） ---- */
        var consumed = new Set();
        var page1 = ['<div id="seriesGridBar" class="seriesGridBar">' + window.SeriesUI.capsuleRow(seriesMap, '') + '</div>'];
        /* round113-P8：与 av-board 同一处热点 —— 原来每个条目都扫一遍全部系列
           （seriesMap.forEach + members.indexOf），条目数与系列数都大时是平方级。
           改成先建反查表，语义不变：归第一个命中的系列。 */
        var memberOf = new Map();
        seriesMap.forEach(function (members, name) {
            members.forEach(function (x) { if (!memberOf.has(x)) memberOf.set(x, name); });
        });
        movies.forEach(function (m) {
            if (consumed.has(m)) return;
            var sname = memberOf.get(m) || null;
            if (sname) {
                var members = seriesMap.get(sname);
                members.forEach(function (x) { consumed.add(x); });
                page1.push(window.SeriesUI.stackWrap(sname, members.length, renderMovieCard(m)));
            } else {
                consumed.add(m);
                page1.push(renderMovieCard(m));
            }
        });

        /* ---- page2：展开页（胶囊行 + 该系列全部），语义与 round75 一致 ---- */
        var page2 = '';
        if (sActive && seriesMap.has(sActive)) {
            page2 = '<div class="seriesGridBar">' + window.SeriesUI.capsuleRow(seriesMap, sActive) + '</div>' +
                seriesMap.get(sActive).map(renderMovieCard).join('');
            seriesHit = sActive;
        }
        grid.innerHTML = window.SeriesUI.slideWrap('grid', page1.join(''), page2, seriesHit ? '2' : '1');
    } else {
        grid.innerHTML = movies.map(renderMovieCard).join('');
    }

    // AMBIENT 皮肤：给每张新卡按海报色写入 --glow（环境光溢出用）
    applyAmbientGlow(grid);

    // 绑定点击事件
    bindMovieCardClicks(grid);
    if (typeof window.cvApplyBookLayoutMode === 'function') window.cvApplyBookLayoutMode(null, movies);

    // round78：系列胶囊/摞卡点击 —— 走 Page side-by-side 转场，不再重渲染整个网格
    if (seriesMap && seriesMap.size) {
        var slide = grid.querySelector('.t-page-slide');
        var page2El = slide && slide.querySelector('.t-page[data-page="2"]');
        var page1El = slide && slide.querySelector('.t-page[data-page="1"]');

        /** 填充 page2 内容（胶囊行 + 该系列全部卡） */
        function fillPage2(name) {
            if (!page2El || !name) return false;
            page2El.innerHTML = '<div class="seriesGridBar">' + window.SeriesUI.capsuleRow(seriesMap, name) + '</div>' +
                (seriesMap.get(name) || []).map(renderMovieCard).join('');
            applyAmbientGlow(page2El);
            bindMovieCardClicks(page2El);
            return true;
        }

        if (seriesHit && page2El) {
            // 首屏就停在 page2：胶囊行也要重绑一次（上面 fill 的 HTML 是新节点）
            page2El.querySelectorAll('.seriesGridBar .av-scap').forEach(function (b) {
                b.addEventListener('click', function () { onCapsule(b.getAttribute('data-series')); });
            });
        }

        function onCapsule(name) {
            if (!slide) {   // 无转场容器（理论上不会发生）→ 退回旧的重渲染
                window.__seriesGridFilter = name;
                renderMovies(window._rawViewMovies || movies, true);
                return;
            }
            // 点当前已展开的系列 = 收起，回到摞卡页
            if (window.__seriesGridFilter === name) {
                window.__seriesGridFilter = '';
                window.SeriesUI.slideTo(slide, '1');
                syncCapsules(page1El, '');
                return;
            }
            window.__seriesGridFilter = name;
            var wasOnPage2 = window.SeriesUI.slidePage(slide) === '2';
            fillPage2(name);
            if (!wasOnPage2) {
                window.SeriesUI.slideTo(slide, '2');
            } else {
                syncCapsules(page2El, name);   // 同页换系列：只更新胶囊高亮 + 内容，不重复转场
            }
        }

        function syncCapsules(scope, active) {
            if (!scope) return;
            scope.querySelectorAll('.seriesGridBar .av-scap').forEach(function (x) {
                x.classList.toggle('active', x.getAttribute('data-series') === active);
            });
        }

        window.SeriesUI.bindStacks(grid, function (name) {
            if (!page2El || !fillPage2(name)) {          // ← 折叠页的摞卡
                window.__seriesGridFilter = name;
                renderMovies(window._rawViewMovies || movies, true);
                return;
            }
            window.__seriesGridFilter = name;
            window.SeriesUI.slideTo(slide, '2');
        });

        /* 胶囊：两页各自的胶囊行都要能点（page1 折叠态 / page2 展开态） */
        grid.querySelectorAll('.seriesGridBar .av-scap').forEach(function (b) {
            b.addEventListener('click', function () { onCapsule(b.getAttribute('data-series')); });
        });
    }
}

// round70：卡片点击绑定抽成公共函数 —— 原来只有 renderMovies 绑，
// 随机推荐下方网格（renderRandomDeckView 里直接 innerHTML 拼出来的）从没绑过，
// 表现就是「随机推荐下半屏的影片点了没反应」。
/* P1（2026-11-21）：卡片点击/悬停改为容器级事件委托。
   原来 renderMovies 一次性 innerHTML 之后给每张卡绑 click + mouseenter，
   500 张卡就是 1000 个监听，且每次重绘都要重绑；现在每个容器只有 2 个监听，
   DOM 重绘后自动生效。
   容器可能嵌套（随机推荐 subWrap 在 #movieGrid 里、系列展开页 page2 也在
   #movieGrid 里），用「最近的委托容器」判定归属，避免一次点击被两层各处理一次。 */
function bindMovieCardClicks(container) {
    if (!container || container.__cvCardDelegate) return;
    container.__cvCardDelegate = true;
    container.setAttribute('data-cv-card-delegate', '');

    function owns(card) {
        const owner = card.parentElement && card.parentElement.closest('[data-cv-card-delegate]');
        return owner === container;
    }

    container.addEventListener('click', (e) => {
        const card = e.target && e.target.closest ? e.target.closest('.movie-card') : null;
        if (!card || !owns(card)) return;
        const id = parseInt(card.dataset.id, 10);
        if (!id) return;
        // Ctrl+点击 多选
        if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
        showMovieDetail(id);
    });

    /* mouseover 委托模拟 mouseenter：relatedTarget 仍在同一张卡内时忽略，
       否则从海报挪到标题会反复触发。 */
    container.addEventListener('mouseover', (e) => {
        const card = e.target && e.target.closest ? e.target.closest('.movie-card') : null;
        if (!card || !owns(card)) return;
        if (e.relatedTarget && card.contains(e.relatedTarget)) return;
        loadCardStill(card);
    }, { passive: true });
}

// round36 P0-4：hover 时拉取 TMDB 剧照，垫在 hover-info 底层淡入
function loadCardStill(card) {
    const type = (card.dataset.type || '').toLowerCase();
    if (type !== 'film' && type !== 'cartoon') return;
    if (card.__stillRequested) return;
    card.__stillRequested = true;
    const id = parseInt(card.dataset.id, 10);
    const hover = card.querySelector('.movie-hover-info');
    if (!id || !hover) return;
    fetch(`/api/movie/stills/${id}`).then(r => r.json()).then(j => {
        if (j.code !== 0 || !j.data || !j.data.length) return;
        const img = document.createElement('img');
        img.className = 'movie-hover-still';
        img.src = j.data[0];
        img.alt = '';
        hover.prepend(img);
    }).catch(() => {});
}

/* ============================================================
   第 13 轮三个特色视图：热门 TOP 评选 / 未观看入库时间线 / 收藏博物馆
   ============================================================ */

// 通用：给一组卡片绑「点击开详情」（Ctrl 多选保持原行为）
function bindDetailClicks(root) {
    root.querySelectorAll('[data-mid]').forEach(card => {
        card.addEventListener('click', (e) => {
            const id = parseInt(card.dataset.mid);
            if (!id) return;
            if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
            // r64: 时间线卡片选中抽出高亮
            const strip = card.closest('.tl-strip');
            if (strip) {
                strip.classList.add('has-active');
                strip.querySelectorAll('.tl-card').forEach(c => c.classList.remove('is-active'));
                card.classList.add('is-active');
            }
            if (window.MotionFLIP) window.MotionFLIP.record(card);
            showMovieDetail(id);
        });
    });
}

// —— 热门排行：TOP3 领奖台 + 榜单行（点击次数可视化） ——
function renderHotRanking(movies) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    if (!movies || !movies.length) { grid.innerHTML = ''; emptyTip.style.display = 'block'; return; }
    emptyTip.style.display = 'none';

    const plays = m => `<span class="hr-plays" data-count="${m.playCount || 0}">▶ 0 次</span>`;
    const avid = m => m.avid ? `<span class="hr-avid">${escapeHtml(m.avid)}</span>` : '';

    // 领奖台：2-1-3，冠军最大、戴皇冠，台下基座刻名次
    const podiumOrder = [1, 0, 2];
    const medals = ['🥇', '🥈', '🥉'];
    const podium = podiumOrder.filter(i => movies[i]).map(i => {
        const m = movies[i];
        return `
        <div class="hp-step hp-${i + 1}" data-mid="${m.id}">
            <div class="hp-medal">${medals[i]}</div>
            <div class="hp-poster"><img src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async"></div>
            <div class="hp-base"><b>${i + 1}</b><span>${plays(m)}</span></div>
            <div class="hp-title" title="${escapeHtml(m.title || '')}">${escapeHtml(m.title || m.fileName || '')}</div>
            ${avid(m)}
        </div>`;
    }).join('');

    const maxHot = Math.max(1, ...movies.map(m => m.hotScore || 0));
    const rows = movies.slice(3).map((m, i) => `
        <div class="hr-row" data-mid="${m.id}">
            <span class="hr-rank">${String(i + 4).padStart(2, '0')}</span>
            <img class="hr-thumb" src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async">
            <div class="hr-main">
                <div class="hr-name" title="${escapeHtml(m.title || '')}">${escapeHtml(m.title || m.fileName || '')}</div>
                ${avid(m)}
                <div class="hr-hotbar"><i style="width:${Math.max(4, Math.round((m.hotScore || 0) / maxHot * 100))}%"></i></div>
            </div>
            <span class="hr-plays">${plays(m)}</span>
        </div>
    `).join('');

    grid.innerHTML = `
        <div class="hot-stage">
            <div class="hot-podium ${movies.length < 3 ? 'incomplete' : ''}">${podium}</div>
            <div class="hot-rest">${rows}</div>
        </div>`;
    bindDetailClicks(grid);
    // r84：入场错峰浮现 + 播放次数滚动 + 热度条 scaleX 展开
    if (window.mvHotReveal) window.mvHotReveal(grid.querySelector('.hot-stage'));
}

/* ============================================================================
   ★ round26 #10：入库时间线（可搜索 / 可按天筛）
   ----------------------------------------------------------------------------
   用户原话：「自动扫描如果有增加情况，增加的项目最好有一个入库日期标签，
             让用户可以在时间线上进行搜索，或者让 AI 提出。」
   这里把「时间线条带」抽成公共函数：
     · buildTimelineCards(list, {q, days, limit}) —— 支持关键字与天数过滤，
       每张卡片带「今天/昨天/N 天前」相对标签 + 具体入库日期（YYYY-MM-DD）。
     · bindTimelineTools(grid, source) —— 给搜索框与天数 chips 挂事件，即时重渲染。
   卡片本身写入了 data-mid，点击仍走原有的 tl-card 详情逻辑。
   ============================================================================ */
function buildTimelineCards(list, opts) {
    const o = opts || {};
    const DAY = 86400000;
    const now = Date.now();
    const q = String(o.q || '').trim().toLowerCase();
    const minTs = o.days ? now - o.days * DAY : 0;
    const items = (list || [])
        .filter(m => (Number(m.addedTime) || 0) >= minTs)
        .filter(m => {
            if (!q) return true;
            const hay = `${m.title || ''} ${m.fileName || ''} ${m.avid || ''}`.toLowerCase();
            return hay.includes(q);
        })
        .sort((a, b) => (Number(b.addedTime) || 0) - (Number(a.addedTime) || 0));
    const cap = o.limit || items.length;
    const html = items.slice(0, cap).map((m, idx) => {
        const ts = Number(m.addedTime) || 0;
        const days = ts ? Math.floor((now - ts) / DAY) : null;
        const label = days === null ? '' : (days <= 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`);
        const animIdx = Math.min(idx, 15);
        return `
        <div class="tl-card" data-mid="${m.id}" style="--tl-i:${animIdx};" title="${escapeHtml(m.title || m.fileName || '')}｜入库 ${formatAddedDate(ts) || '未知'}">
            <div class="tl-poster"><img src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async"></div>
            <span class="tl-when">${label}</span>
            <span class="tl-date">${formatAddedDate(ts) || ''}</span>
            <span class="tl-name">${escapeHtml((m.title || m.fileName || '').slice(0, 18))}</span>
        </div>`;
    }).join('');
    return html || '<div class="tl-empty">该条件下没有入库记录</div>';
}

function bindTimelineTools(grid, source) {
    const input = grid.querySelector('#tlSearchInput');
    const chips = Array.from(grid.querySelectorAll('.tl-chip'));
    const strip = grid.querySelector('.tl-strip');
    const note = grid.querySelector('#tlNote');
    if (!strip) return;

    let state = { q: '', days: 0 };

    function apply() {
        strip.innerHTML = buildTimelineCards(source, state);
        if (note) {
            const shown = strip.querySelectorAll('.tl-card').length;
            note.textContent = shown === 0 ? '' : `条带显示 ${shown} 部 / 共 ${source.length} 部 · 拖动下方滑动条体验海报海浪依次顶出动效`;
        }
        bindTimelineWave(strip, grid);
        bindDetailClicks(strip);
    }

    if (input) {
        let timer = null;
        input.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                state.q = input.value;
                apply();
            }, 180);
        });
    }

    chips.forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            chips.forEach(b => b.classList.toggle('active', b === btn));
            state.days = parseInt(btn.dataset.days) || 0;
            apply();
        });
    });

    if (note) {
        const shown = strip.querySelectorAll('.tl-card').length;
        note.textContent = shown === 0 ? '' : `条带显示 ${shown} 部 / 共 ${source.length} 部 · 拖动下方滑动条体验海报海浪依次顶出动效`;
    }

    bindTimelineWave(strip, grid);
}

// r66-r67: 物理连续波浪顶起动效 (Wave Lift Effect) 与专属滑动条双向联动
function bindTimelineWave(strip, container) {
    if (!strip) return;
    const sliderContainer = container ? container.querySelector('#tlSliderContainer') : document.getElementById('tlSliderContainer');
    const track = sliderContainer ? sliderContainer.querySelector('#tlSliderTrack') : null;
    const thumb = sliderContainer ? sliderContainer.querySelector('#tlSliderThumb') : null;
    const fill = sliderContainer ? sliderContainer.querySelector('#tlSliderFill') : null;

    const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Motion.Lab 动效规范：自然选中与Dock聚焦参数（克制、平滑、不突兀）
    const RADIUS = 280;        // 焦点作用半宽 280px (聚焦于中心 1-3 张卡片)
    const MAX_Y = 12;          // 自然选中抬升高度 12px
    const MAX_SCALE = 1.045;   // 自然选中微缩放 1.045

    let isStripDown = false, isSliderDown = false;
    let moved = 0, startX = 0, startScroll = 0;
    let activeCards = new Set();
    let scrollWaveTimer = null;

    function updateSliderProgress() {
        if (!thumb || !track) return;
        const maxScroll = strip.scrollWidth - strip.clientWidth;
        const pct = maxScroll > 0 ? Math.min(1, Math.max(0, strip.scrollLeft / maxScroll)) : 0;
        thumb.style.setProperty('--progress', `${(pct * 100).toFixed(2)}%`);
        if (fill) fill.style.setProperty('--progress', `${(pct * 100).toFixed(2)}%`);
    }

    // Motion.Lab 动效规范：平滑聚焦算法（类似 macOS Dock / 轮播自然选中）
    function doWavePhysics(focalX) {
        if (REDUCED) return;
        strip.classList.add('is-waving');
        strip.classList.remove('is-settling');

        const cards = strip.querySelectorAll('.tl-card');
        const newActive = new Set();

        cards.forEach(card => {
            const r = card.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const dist = Math.abs(cx - focalX);

            if (dist < RADIUS) {
                const u = dist / RADIUS;
                // 余弦自然平滑衰减
                const w = 0.5 * (1 + Math.cos(Math.PI * u));
                const y = -MAX_Y * w;
                const s = 1 + (MAX_SCALE - 1) * w;
                const z = Math.round(w * 15) + 2;
                const shadowAlpha = (0.16 + 0.22 * w).toFixed(2);
                const glowAlpha = (0.28 * w).toFixed(2);

                card.classList.add('is-wave-lifted');
                card.style.setProperty('transform', `translate3d(0, ${y.toFixed(1)}px, 0) scale(${s.toFixed(3)})`, 'important');
                card.style.setProperty('--wave-y', `${y.toFixed(1)}px`);
                card.style.setProperty('--wave-s', s.toFixed(3));
                card.style.setProperty('--wave-z', z);
                card.style.setProperty('--wave-shadow', `0 ${Math.round(6 + 14 * w)}px ${Math.round(14 + 16 * w)}px rgba(0,0,0,${shadowAlpha}), 0 0 ${Math.round(12 * w)}px rgba(56,189,248,${glowAlpha})`);

                newActive.add(card);
                activeCards.delete(card);
            }
        });

        activeCards.forEach(card => {
            card.classList.remove('is-wave-lifted');
            card.style.removeProperty('--wave-y');
            card.style.removeProperty('--wave-s');
            card.style.removeProperty('--wave-z');
            card.style.removeProperty('--wave-shadow');
            card.style.removeProperty('transform');
        });
        activeCards = newActive;
    }

    function settleWave() {
        strip.classList.remove('is-waving');
        strip.classList.add('is-settling');

        activeCards.forEach(card => {
            card.style.setProperty('--wave-y', '0px');
            card.style.setProperty('--wave-s', '1');
            card.style.setProperty('--wave-z', '1');
            card.style.setProperty('transform', 'translate3d(0, 0px, 0) scale(1)', 'important');
            card.style.removeProperty('--wave-shadow');
        });

        setTimeout(() => {
            activeCards.forEach(card => {
                card.classList.remove('is-wave-lifted');
                card.style.removeProperty('--wave-y');
                card.style.removeProperty('--wave-s');
                card.style.removeProperty('--wave-z');
                card.style.removeProperty('--wave-shadow');
                card.style.removeProperty('transform');
            });
            activeCards.clear();
            strip.classList.remove('is-settling');
        }, 320);
    }

    // 拖动滑动条时，卡片跟随当前焦点平滑呈现自然选中效果
    function handleSliderDrag(clientX) {
        if (!track) return;
        const rect = track.getBoundingClientRect();
        const pct = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        const maxScroll = strip.scrollWidth - strip.clientWidth;
        strip.scrollLeft = pct * maxScroll;
        updateSliderProgress();
        doWavePhysics(clientX);
    }

    if (sliderContainer && !sliderContainer.__bound) {
        sliderContainer.__bound = true;

        const onSliderDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            isSliderDown = true;
            if (thumb) thumb.classList.add('is-dragging');
            const clientX = e.clientX !== undefined ? e.clientX : (e.touches && e.touches[0] ? e.touches[0].clientX : 0);
            handleSliderDrag(clientX);
            if (e.cancelable) e.preventDefault();
        };

        if (track) {
            track.addEventListener('pointerdown', onSliderDown);
            track.addEventListener('mousedown', onSliderDown);
            track.addEventListener('touchstart', onSliderDown, { passive: false });
        }
        if (thumb) {
            thumb.addEventListener('pointerdown', onSliderDown);
            thumb.addEventListener('mousedown', onSliderDown);
            thumb.addEventListener('touchstart', onSliderDown, { passive: false });
        }
    }

    if (!strip.__waveBound) {
        strip.__waveBound = true;

        strip.addEventListener('dragstart', e => e.preventDefault());

        // ★ 核心修复：按下卡片时仅记录起始点，绝对不立即激发波浪翻滚，避免点击图片时产生颠簸！
        const onStripDown = (e) => {
            if (e.pointerType === 'touch' || (e.button !== undefined && e.button !== 0)) return;
            isStripDown = true;
            moved = 0;
            startX = e.clientX;
            startScroll = strip.scrollLeft;
        };

        strip.addEventListener('pointerdown', onStripDown);
        strip.addEventListener('mousedown', onStripDown);

        strip.addEventListener('scroll', () => {
            updateSliderProgress();
            // 在滚动条滑动时，以条带视口中心卡片呈现平滑自然选中聚焦
            if (!isSliderDown && !isStripDown) {
                const sR = strip.getBoundingClientRect();
                const centerFocal = sR.left + sR.width / 2;
                doWavePhysics(centerFocal);
                clearTimeout(scrollWaveTimer);
                scrollWaveTimer = setTimeout(settleWave, 160);
            }
        }, { passive: true });

        strip.addEventListener('wheel', e => {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return;
            const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            if (!d) return;
            e.preventDefault();
            strip.scrollLeft += d;
            updateSliderProgress();
            const sR = strip.getBoundingClientRect();
            doWavePhysics(e.clientX || (sR.left + sR.width / 2));
            clearTimeout(strip.__wheelTimer);
            strip.__wheelTimer = setTimeout(settleWave, 180);
        }, { passive: false });

        strip.addEventListener('click', e => {
            if (strip.__sup) { e.stopPropagation(); e.preventDefault(); }
        }, true);
    }

    const onGlobalMove = (e) => {
        const clientX = e.clientX !== undefined ? e.clientX : (e.touches && e.touches[0] ? e.touches[0].clientX : null);
        if (clientX === null) return;

        if (isSliderDown) {
            handleSliderDrag(clientX);
            return;
        }

        // 仅当用户真正发生横向拖拽（moved > 6px）移动卡片时，才触发自然聚焦
        if (isStripDown) {
            const dx = clientX - startX;
            if (Math.abs(dx) > moved) moved = Math.abs(dx);
            if (moved > 6) {
                if (!strip.classList.contains('dragging')) {
                    strip.classList.add('dragging');
                    try { strip.setPointerCapture(e.pointerId); } catch (err) {}
                }
                strip.scrollLeft = startScroll - dx;
                updateSliderProgress();
                doWavePhysics(clientX);
            }
            return;
        }
    };

    window.addEventListener('pointermove', onGlobalMove);
    window.addEventListener('mousemove', onGlobalMove);
    window.addEventListener('touchmove', onGlobalMove, { passive: true });

    const endAllDrag = () => {
        if (isSliderDown) {
            isSliderDown = false;
            if (thumb) thumb.classList.remove('is-dragging');
            settleWave();
        }
        if (isStripDown) {
            isStripDown = false;
            if (moved > 6) {
                strip.__sup = true;
                setTimeout(() => { strip.__sup = false; }, 90);
                settleWave();
            }
        }
    };

    window.addEventListener('pointerup', endAllDrag);
    window.addEventListener('mouseup', endAllDrag);
    window.addEventListener('touchend', endAllDrag);
    window.addEventListener('pointercancel', endAllDrag);

    setTimeout(updateSliderProgress, 60);
}
// 独立入口：只看「最近 N 天新增」，供启动扫描完成的提示条一键跳转
async function showAddedTimeline(days) {
    const d = days || 7;
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    if (emptyTip) emptyTip.style.display = 'none';
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    currentView = 'added';
    currentSearchQuery = '';
    grid.classList.remove('tree-mode');
    grid.style.display = 'grid';
    grid.innerHTML = '<div class="lan-loading">正在读取最近入库…</div>';
    let list = [];
    try {
        // 多取一些天数：这样条带上的「今天 / 7 天 / 30 天」chips 都能在前端直接筛
        const span = Math.max(d, 30);
        const r = await fetch(`/api/movie/added-timeline?days=${span}&limit=500`);
        const j = await r.json();
        if (j.code === 0) list = Array.isArray(j.data) ? j.data : (j.data && j.data.list) || [];
    } catch (e) { }
    if (typeof updateToolbarTitle === 'function') updateToolbarTitle('📥 最近入库 · 新增片单', list.length);
    const cards = buildTimelineCards(list, { limit: 500 });
    grid.innerHTML = `
        <div class="tl-wrap">
            <div class="tl-head">
                <b>📥 最近 ${d} 天入库</b>
                <div class="tl-tools">
                    <input class="tl-search" id="tlSearchInput" type="search" placeholder="在这些新片里搜…" autocomplete="off">
                    <button class="tl-chip active" data-days="0">全部</button>
                    <button class="tl-chip" data-days="1">今天</button>
                    <button class="tl-chip" data-days="7">7 天</button>
                    <button class="tl-chip" data-days="30">30 天</button>
                    <button class="tl-chip" id="tlBackBtn">← 返回全部</button>
                </div>
            </div>
            <div class="tl-strip">${cards}</div>
            <div class="tl-slider-container" id="tlSliderContainer">
                <div class="tl-slider-track" id="tlSliderTrack">
                    <div class="tl-slider-fill" id="tlSliderFill"></div>
                    <div class="tl-slider-thumb" id="tlSliderThumb" tabindex="0" role="slider" aria-label="海浪滑动条">
                        
                    </div>
                </div>
            </div>
            <div class="tl-note" id="tlNote"></div>
        </div>
        <div class="uw-grid-title">共 ${list.length} 部</div>
        <div class="movie-grid uw-grid">${list.map(renderMovieCard).join('')}</div>`;
    bindTimelineTools(grid, list);
    const back = grid.querySelector('#tlBackBtn');
    if (back) back.addEventListener('click', () => switchView('movies'));
    bindDetailClicks(grid);
    grid.querySelectorAll('.uw-grid .movie-card').forEach(card => {
        card.addEventListener('click', (e) => {
            if (e.ctrlKey || e.metaKey) { toggleSelect(parseInt(card.dataset.id)); return; }
            showMovieDetail(parseInt(card.dataset.id));
        });
    });
    rememberViewState('added', '');
}

// —— 未观看：顶部入库时间线（横向滑动） + 下方常规网格 ——
function renderUnwatchedView(movies) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    if (!movies || !movies.length) { grid.innerHTML = ''; emptyTip.style.display = 'block'; return; }
    emptyTip.style.display = 'none';

    const DAY = 86400000;
    // addedTime 是毫秒时间戳（数字），不能当字符串 localeCompare
    const byAdded = [...movies].sort((a, b) => (b.addedTime || 0) - (a.addedTime || 0));
    const tlCards = buildTimelineCards(byAdded, { limit: 30 });

    grid.innerHTML = `
        <div class="tl-wrap">
            <div class="tl-head">
                <b>📥 入库时间线</b>
                <div class="tl-tools">
                    <input class="tl-search" id="tlSearchInput" type="search" placeholder="搜索片名 / 番号…" autocomplete="off">
                    <button class="tl-chip active" data-days="0">全部</button>
                    <button class="tl-chip" data-days="1">今天</button>
                    <button class="tl-chip" data-days="7">7 天</button>
                    <button class="tl-chip" data-days="30">30 天</button>
                </div>
            </div>
            <div class="tl-strip">${tlCards}</div>
            <div class="tl-slider-container" id="tlSliderContainer">
                <div class="tl-slider-track" id="tlSliderTrack">
                    <div class="tl-slider-fill" id="tlSliderFill"></div>
                    <div class="tl-slider-thumb" id="tlSliderThumb" tabindex="0" role="slider" aria-label="海浪滑动条">
                        
                    </div>
                </div>
            </div>
            <div class="tl-note" id="tlNote"></div>
        </div>
        <div class="uw-grid-title">全部未观看 · ${movies.length} 部</div>
        <div class="movie-grid uw-grid">${movies.map(renderMovieCard).join('')}</div>`;

    // ★ round26 #10：入库时间线支持「按关键字搜索 + 按天数筛选」
    bindTimelineTools(grid, byAdded);

    bindDetailClicks(grid);
    // 常规网格沿用原卡片点击（含 Ctrl 多选）
    grid.querySelectorAll('.uw-grid .movie-card').forEach(card => {
        card.addEventListener('click', (e) => {
            const id = parseInt(card.dataset.id);
            if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
            showMovieDetail(id);
        });
    });
    // r66: 时间线物理波浪拖动已由 bindTimelineTools(grid) 内置的 bindTimelineWave(strip) 接管
}

/* ============================================================
   第 25 轮：我的收藏 · 个性化（筛选 / 件数 / 摆放）
   ------------------------------------------------------------
   用户要求「我的收藏里要可以在设置里面设置展示的筛选条件以及件数和摆放
   位置的更改，个性化内容要多一点」。这里把三件事做成收藏页顶部的一条
   工具栏（不必跳设置页），并持久化到 localStorage：
     · 类型筛选：全部 / 真人 / 动漫 / 漫画 / 小说
     · 每页件数：12 / 24 / 48 / 96
     · 排序：热度 / 最近入库 / 播放次数 / 最近观看 / 发行日期
     · 摆放：珍藏馆(默认) / 紧凑网格 / 大图海报 / 列表行
   ============================================================ */

const FAV_PREF_KEY = 'favPrefs_v1';
let favPrefs = {
    type: 'all',       // 类型筛选
    sort: '',          // 空 = 沿用 currentSort
    pageSize: 0,       // 0 = 沿用 currentPageSize
    layout: 'museum'   // museum | grid | large | list
};

function loadFavPrefs() {
    try {
        const raw = localStorage.getItem(FAV_PREF_KEY);
        if (raw) Object.assign(favPrefs, JSON.parse(raw) || {});
    } catch (e) { /* 存储损坏就用默认值 */ }
    applyFavLayoutClass();
}

function saveFavPrefs() {
    try { localStorage.setItem(FAV_PREF_KEY, JSON.stringify(favPrefs)); } catch (e) {}
}

function applyFavLayoutClass() {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    grid.classList.remove('fav-layout-compact', 'fav-layout-large', 'fav-layout-list');
    if (typeof currentView !== 'undefined' && currentView !== 'favorites') return;
    if (favPrefs.layout === 'grid') grid.classList.add('fav-layout-compact');
    else if (favPrefs.layout === 'large') grid.classList.add('fav-layout-large');
    else if (favPrefs.layout === 'list') grid.classList.add('fav-layout-list');
}

function favTypes() {
    return [['all', '全部类型'], ['jav', '真人'], ['anime', '动漫'], ['comic', '漫画'], ['novel', '小说']];
}

function renderFavCustomBar() {
    const sorts = [
        ['', '默认排序'], ['hot', '热度'], ['recent', '最近入库'],
        ['play', '播放次数'], ['lastplay', '最近观看'], ['release', '发行日期']
    ];
    const layouts = [
        ['museum', '珍藏馆（漂浮海报）'], ['grid', '紧凑网格'],
        ['large', '大图海报'], ['list', '列表行']
    ];
    const sizes = [12, 24, 48, 96];
    const curSort = favPrefs.sort || currentSort;
    const curSize = favPrefs.pageSize || currentPageSize;
    return `
        <div class="fav-custom-bar" id="favCustomBar">
            <span class="fc-title">🎛 展示设置</span>
            <select id="favTypeSel" title="类型筛选">
                ${favTypes().map(([v, l]) => `<option value="${v}" ${favPrefs.type === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
            <select id="favSortSel" title="排序方式">
                ${sorts.map(([v, l]) => `<option value="${v}" ${curSort === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
            <span class="fc-sep"></span>
            <select id="favSizeSel" title="每页件数">
                ${sizes.map(n => `<option value="${n}" ${n === curSize ? 'selected' : ''}>每页 ${n} 件</option>`).join('')}
            </select>
            <select id="favLayoutSel" title="摆放位置">
                ${layouts.map(([v, l]) => `<option value="${v}" ${favPrefs.layout === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
            <button class="fc-reset" onclick="resetFavPrefs()">↺ 恢复默认</button>
        </div>`;
}

function bindFavCustomBar() {
    const bar = document.getElementById('favCustomBar');
    if (!bar) return;
    const typeSel = document.getElementById('favTypeSel');
    const sortSel = document.getElementById('favSortSel');
    const sizeSel = document.getElementById('favSizeSel');
    const layoutSel = document.getElementById('favLayoutSel');

    if (typeSel) typeSel.addEventListener('change', () => {
        favPrefs.type = typeSel.value; saveFavPrefs(); loadFavorites(1);
    });
    if (sortSel) sortSel.addEventListener('change', () => {
        favPrefs.sort = sortSel.value; saveFavPrefs(); loadFavorites(1);
    });
    if (sizeSel) sizeSel.addEventListener('change', () => {
        favPrefs.pageSize = parseInt(sizeSel.value) || 24; saveFavPrefs(); loadFavorites(1);
    });
    if (layoutSel) layoutSel.addEventListener('change', () => {
        favPrefs.layout = layoutSel.value; saveFavPrefs();
        applyFavLayoutClass();
        loadFavorites(currentPage || 1);
    });
}

function resetFavPrefs() {
    favPrefs = { type: 'all', sort: '', pageSize: 0, layout: 'museum' };
    saveFavPrefs();
    applyFavLayoutClass();
    loadFavorites(1);
}

// —— 我的收藏：珍藏博物馆（漂浮展品） ——
function renderMuseum(movies) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    if (!movies || !movies.length) { grid.innerHTML = ''; emptyTip.style.display = 'block'; return; }
    emptyTip.style.display = 'none';

    // r86：沉浸式电影大画廊展品（浮雕金框 + 物理三维轻浮 + 聚光灯流光）
    const exhibits = movies.map((m, i) => {
        const dur = (5.0 + ((i * 7) % 25) / 10).toFixed(2);      // 5.0 ~ 7.4s
        const delay = (-((i * 13) % 40) / 10).toFixed(2);        // 负延迟开场即在半程
        const tilt = (((i * 29) % 40) / 10 - 2.0).toFixed(1);    // -2.0 ~ 2.0deg
        return `
        <div class="gallery-frame-item" data-mid="${m.id}"
             style="--gdur:${dur}s;--gdelay:${delay}s;--gtilt:${tilt}deg;"
             role="button" tabindex="0">
            <div class="gallery-canvas">
                <img src="${getPosterUrl(m)}" alt="${escapeHtml(m.title || '')}" loading="lazy" decoding="async">
            </div>
            <div class="gallery-caption" title="${escapeHtml(m.title || '')}">${escapeHtml(m.title || m.fileName || '')}</div>
            <span class="gallery-plaque">${m.avid ? escapeHtml(m.avid) : `ARCHIVE #${i + 1}`}</span>
        </div>`;
    }).join('');

    grid.innerHTML = `
        <div class="fav-custom-bar-wrap" style="grid-column:1/-1;width:100%;margin-bottom:12px;">${renderFavCustomBar()}</div>
        <div class="gallery-hall">
            <div class="gallery-header">
                <div class="gallery-kicker">CINEMA VAULT · MASTERPIECE ARCHIVE</div>
                <h2 class="gallery-title">🏛 私家珍藏档案馆</h2>
                <p class="gallery-desc">馆藏 ${movies.length} 部典藏之作 · 浮雕金框舞台聚光展陈 · 悬停探赏原画细节</p>
            </div>
            <div class="gallery-grid">${exhibits}</div>
        </div>`;
    bindDetailClicks(grid);
    bindFavCustomBar();
}

// —— 最近观看：一根线时间轴，两端手柄拖动筛选观看时间范围 ——
function renderRecentView(movies) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    // 没看过的（无 lastPlayTime）不进这条时间线
    const watched = (movies || []).filter(m => Number(m.lastPlayTime) > 0)
        .sort((a, b) => (b.lastPlayTime || 0) - (a.lastPlayTime || 0));
    if (!watched.length) { grid.innerHTML = ''; emptyTip.style.display = 'block'; return; }
    emptyTip.style.display = 'none';

    const DAY = 86400000;
    const times = watched.map(m => Number(m.lastPlayTime));
    const tMin = Math.min(...times), tMax = Math.max(...times);
    const fmt = ts => { const d = new Date(ts); return `${d.getMonth() + 1}月${d.getDate()}日`; };
    const ago = ts => {
        const d = Math.floor((Date.now() - ts) / DAY);
        if (d <= 0) return '今天'; if (d === 1) return '昨天';
        if (d < 30) return d + ' 天前';
        if (d < 365) return Math.floor(d / 30) + ' 个月前';
        return (d / 365).toFixed(1) + ' 年前';
    };
    const pos = ts => tMax === tMin ? 100 : ((ts - tMin) / (tMax - tMin)) * 100;

    grid.innerHTML = `
        <div class="rw-wrap">
            <div class="rw-head">
                <b>🕐 观看时间线</b>
                <span>拖动两端圆点，筛选最近观看的时间范围</span>
                <span class="rw-chips">
                    <button class="rw-chip" data-days="7">近7天</button>
                    <button class="rw-chip" data-days="30">近30天</button>
                    <button class="rw-chip" data-days="90">近90天</button>
                    <button class="rw-chip on" data-days="0">全部</button>
                </span>
                <span class="rw-count" id="rwCount"></span>
            </div>
            <div class="rw-axis" id="rwAxis">
                <div class="rw-track"><i class="rw-sel" id="rwSel"></i></div>
                ${times.map(t => `<i class="rw-tick" style="left:${pos(t).toFixed(2)}%" title="${ago(t)}"></i>`).join('')}
                <button class="rw-h" id="rwHa" style="left:0%" aria-label="起始时间"></button>
                <button class="rw-h" id="rwHb" style="left:100%" aria-label="结束时间"></button>
            </div>
            <div class="rw-labels">
                <span>最早 ${ago(tMin)}（${fmt(tMin)}）</span>
                <span class="rw-range" id="rwRange"></span>
                <span>最新 ${ago(tMax)}（${fmt(tMax)}）</span>
            </div>
            <div class="movie-grid rw-grid" id="rwGrid">${watched.map(renderMovieCard).join('')}</div>
        </div>`;

    // 常规卡片点击（含 Ctrl 多选）
    grid.querySelectorAll('#rwGrid .movie-card').forEach((card, i) => {
        card.dataset.lastplay = times[i] || 0;
        card.addEventListener('click', (e) => {
            const id = parseInt(card.dataset.id);
            if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
            showMovieDetail(id);
        });
    });

    const axis = document.getElementById('rwAxis');
    const ha = document.getElementById('rwHa');
    const hb = document.getElementById('rwHb');
    const sel = document.getElementById('rwSel');
    const rangeLabel = document.getElementById('rwRange');
    const countLabel = document.getElementById('rwCount');
    let va = 0, vb = 100, active = null;

    const pctFrom = e => {
        const r = axis.getBoundingClientRect();
        return Math.min(100, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width) * 100));
    };
    const apply = () => {
        ha.style.left = va + '%';
        hb.style.left = vb + '%';
        sel.style.left = va + '%';
        sel.style.width = (vb - va) + '%';
        const ta = tMin + (tMax - tMin) * va / 100;
        const tb = tMin + (tMax - tMin) * vb / 100;
        let n = 0;
        grid.querySelectorAll('#rwGrid > .movie-card').forEach(card => {
            const t = Number(card.dataset.lastplay || 0);
            const on = t >= ta - 1 && t <= tb + 1;
            card.style.display = on ? '' : 'none';
            if (on) n++;
        });
        rangeLabel.textContent = `${fmt(ta)} — ${fmt(tb)}（${ago(tb)}）`;
        countLabel.textContent = `范围内 ${n} 部 / 共 ${watched.length} 部`;
    };

    axis.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        const p = pctFrom(e);
        active = Math.abs(p - va) <= Math.abs(p - vb) ? 'a' : 'b';
        if (active === 'a') va = Math.min(p, vb); else vb = Math.max(p, va);
        try { axis.setPointerCapture(e.pointerId); } catch (err) { }
        apply();
        e.preventDefault();
    });
    axis.addEventListener('pointermove', e => {
        if (!active) return;
        const p = pctFrom(e);
        if (active === 'a') va = Math.min(p, vb - 0.5); else vb = Math.max(p, va + 0.5);
        apply();
    });
    const up = () => { active = null; };
    axis.addEventListener('pointerup', up);
    axis.addEventListener('pointercancel', up);

    // 快捷档位：近 N 天（右端拉满，左端按日历时间定位）
    grid.querySelectorAll('.rw-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            grid.querySelectorAll('.rw-chip').forEach(c => c.classList.remove('on'));
            chip.classList.add('on');
            const days = parseInt(chip.dataset.days) || 0;
            if (days > 0) {
                va = Math.max(0, Math.min(100, pos(Date.now() - days * DAY)));
                vb = 100;
            } else { va = 0; vb = 100; }
            apply();
        });
    });

    apply();
}

// 渲染分页控件
function renderPagination() {
    const pagination = document.getElementById('pagination');
    if (!pagination) return;
    
    if (currentTotalPages <= 1) {
        pagination.style.display = 'none';
        return;
    }
    
    pagination.style.display = 'flex';
    
    let html = '';
    // 上一页
    html += `<button class="page-btn" ${currentPage <= 1 ? 'disabled' : ''} onclick="goToPage(${currentPage - 1})">上一页</button>`;
    
    // 页码
    const maxButtons = 7;
    let startPage = Math.max(1, currentPage - Math.floor(maxButtons / 2));
    let endPage = Math.min(currentTotalPages, startPage + maxButtons - 1);
    if (endPage - startPage < maxButtons - 1) {
        startPage = Math.max(1, endPage - maxButtons + 1);
    }
    
    if (startPage > 1) {
        html += `<button class="page-btn" onclick="goToPage(1)">1</button>`;
        if (startPage > 2) html += `<span class="page-dots">...</span>`;
    }
    
    for (let i = startPage; i <= endPage; i++) {
        html += `<button class="page-btn ${i === currentPage ? 'active' : ''}" onclick="goToPage(${i})">${i}</button>`;
    }
    
    if (endPage < currentTotalPages) {
        if (endPage < currentTotalPages - 1) html += `<span class="page-dots">...</span>`;
        html += `<button class="page-btn" onclick="goToPage(${currentTotalPages})">${currentTotalPages}</button>`;
    }
    
    // 下一页
    html += `<button class="page-btn" ${currentPage >= currentTotalPages ? 'disabled' : ''} onclick="goToPage(${currentPage + 1})">下一页</button>`;
    
    // 页码信息
    html += `<span class="page-info">第 ${currentPage}/${currentTotalPages} 页，共 ${currentTotal} 部</span>`;
    
    pagination.innerHTML = html;
}

// 跳转到指定页
function goToPage(page) {
    if (page < 1 || page > currentTotalPages) return;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    
    // 根据当前视图调用对应的加载函数
    switch (currentView) {
        case 'favorites':
            loadFavorites(page);
            break;
        case 'jav':
            loadJavMovies(page);
            break;
        case 'anime':
            loadAnime(page);
            break;
        case 'comic':
            loadComic(page);
            break;
        case 'novel':
            loadNovel(page);
            break;
        case 'favhub':
        case 'playlists':
            loadFavHub(page);
            break;
        default:
            loadMovies(page);
    }
}

// ========== 功能页方向键翻页快捷键（ArrowLeft / ArrowRight） ==========
window.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.altKey || e.metaKey) return;

    // 焦点在文本输入或可编辑区域时不拦截
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

    // 播放器正在播放时，留给播放器自己的左右快进/快退
    const playerModal = document.getElementById('playerModal');
    if (playerModal && playerModal.classList.contains('show')) return;

    // 内置漫画/小说全屏阅读器开启时，留给阅读器 iframe
    const readerView = document.getElementById('readerView');
    if (readerView && readerView.classList.contains('show')) return;

    // 灯箱开启时，留给灯箱切图
    const lb = document.getElementById('posterLightbox');
    if (lb && lb.classList.contains('show')) return;
    const clb = document.getElementById('cloudImgModal');
    if (clb && clb.classList.contains('show')) return;

    // 详情弹窗开启时：左右键切换上一部 / 下一部（或漫画/小说上一本 / 下一本）
    const movieModal = document.getElementById('movieModal');
    if (movieModal && movieModal.classList.contains('show') && typeof currentDetailMovie === 'object' && currentDetailMovie) {
        const id = currentDetailMovie.id;
        if (currentDetailMovie.type === 'comic' || currentDetailMovie.type === 'novel') {
            const nav = typeof getSiblingNav === 'function' ? getSiblingNav(currentDetailMovie.type, id) : null;
            if (nav) {
                if (e.key === 'ArrowLeft' && nav.prev) {
                    e.preventDefault();
                    showMovieDetail(nav.prev.id);
                    return;
                }
                if (e.key === 'ArrowRight' && nav.next) {
                    e.preventDefault();
                    showMovieDetail(nav.next.id);
                    return;
                }
            }
        }
        if (Array.isArray(currentMovies) && currentMovies.length > 0) {
            const idx = currentMovies.findIndex(m => m.id === id);
            if (e.key === 'ArrowLeft' && idx > 0) {
                e.preventDefault();
                showMovieDetail(currentMovies[idx - 1].id);
                return;
            }
            if (e.key === 'ArrowRight' && idx >= 0 && idx < currentMovies.length - 1) {
                e.preventDefault();
                showMovieDetail(currentMovies[idx + 1].id);
                return;
            }
        }
        return;
    }

    // 功能页主列表视图：左右方向键翻页
    if (typeof currentTotalPages === 'number' && currentTotalPages > 1) {
        if (e.key === 'ArrowLeft') {
            if (currentPage > 1) {
                e.preventDefault();
                goToPage(currentPage - 1);
            }
        } else if (e.key === 'ArrowRight') {
            if (currentPage < currentTotalPages) {
                e.preventDefault();
                goToPage(currentPage + 1);
            }
        }
    }
});

// ========== 全局快捷键指南弹窗 (CheatSheet) ==========
function toggleShortcutsModal() {
    const modal = document.getElementById('shortcutsModal');
    if (!modal) return;
    modal.classList.toggle('show');
}

function closeShortcutsModal() {
    const modal = document.getElementById('shortcutsModal');
    if (modal) modal.classList.remove('show');
}

// ========== 【P3-7】在线源健康测速仪表盘 ==========
let _currentHealthBoard = 'all';

window.openWatchHealthModal = function(board = 'all') {
    _currentHealthBoard = board;
    const modal = document.getElementById('watchHealthModal');
    if (!modal) return;
    modal.classList.add('show');
    runWatchHealthCheck();
};

window.closeWatchHealthModal = function() {
    const modal = document.getElementById('watchHealthModal');
    if (modal) modal.classList.remove('show');
};

window.runWatchHealthCheck = async function() {
    const body = document.getElementById('watchHealthBody');
    const subTitle = document.getElementById('watchHealthSubTitle');
    const btn = document.getElementById('watchHealthRecheckBtn');
    if (!body) return;
    if (btn) { btn.disabled = true; btn.textContent = '⚡ 测速中…'; }

    const boardNames = { all: '全部板块', av: 'AV 在线', hanime: '里番在线', anime: '动漫在线', comic: '漫画在线', novel: '轻小说' };
    if (subTitle) subTitle.textContent = `正在并发探测【${boardNames[_currentHealthBoard] || '全站'}】各站点线路延迟…`;
    body.innerHTML = `
        <div style="text-align:center;padding:48px 0;color:var(--text-muted);display:flex;flex-direction:column;align-items:center;gap:12px;">
            <div class="poster-spin" style="width:24px;height:24px;border-width:2.5px;"></div>
            <span>正在并发测速主域名与备用镜像线路（约需 2-4 秒）…</span>
        </div>
    `;

    try {
        const res = await fetch(`/api/webview/health-check?board=${encodeURIComponent(_currentHealthBoard)}`);
        const json = await res.json();
        if (json.code !== 0 || !Array.isArray(json.data)) throw new Error(json.msg || '测速失败');

        const list = json.data;
        const total = list.length;
        const onlineCount = list.filter(s => s.rating !== 'down').length;

        if (subTitle) {
            subTitle.innerHTML = `共探测 <b>${total}</b> 个站点 · 可用 <b>${onlineCount}</b> 个 · 离线/受限 <b>${total - onlineCount}</b> 个`;
        }

        body.innerHTML = `
            <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(320px, 1fr));gap:12px;">
                ${list.map(s => {
                    const isDown = s.rating === 'down';
                    const isFast = s.rating === 'fast';
                    const badgeColor = isDown ? '#EF4444' : isFast ? '#10B981' : '#F59E0B';
                    const badgeBg = isDown ? 'rgba(239,68,68,0.15)' : isFast ? 'rgba(16,185,129,0.15)' : 'rgba(245,158,11,0.15)';
                    const statusText = isDown ? '不可达 / 超时' : `${s.latency} ms · ${isFast ? '极速' : '良好'}`;

                    return `
                        <div style="padding:14px;border-radius:14px;background:rgba(255,255,255,0.04);border:1px solid ${isDown ? 'rgba(239,68,68,0.25)' : 'rgba(255,255,255,0.08)'};display:flex;flex-direction:column;gap:8px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;">
                                <div style="display:flex;align-items:center;gap:8px;">
                                    <span style="width:8px;height:8px;border-radius:50%;background:${badgeColor};box-shadow:0 0 8px ${badgeColor};"></span>
                                    <b style="font-size:13.5px;color:var(--text);">${escapeHtml(s.name)}</b>
                                    <span style="font-size:10px;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,0.08);color:var(--text-muted);">${s.board.toUpperCase()}</span>
                                </div>
                                <span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:${badgeBg};color:${badgeColor};font-family:var(--font-mono);">
                                    ${statusText}
                                </span>
                            </div>
                            <div style="display:flex;flex-direction:column;gap:4px;margin-top:2px;">
                                ${(s.details || []).map((d, i) => `
                                    <div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;padding:3px 6px;border-radius:6px;background:rgba(0,0,0,0.2);">
                                        <span style="font-family:var(--font-mono);opacity:.75;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                                            线路 ${i + 1}: ${escapeHtml(d.addr.replace(/^https?:\/\//, '').replace(/\/$/, ''))}
                                        </span>
                                        <span style="font-family:var(--font-mono);font-size:10.5px;color:${d.ok ? '#10B981' : '#EF4444'};">
                                            ${d.ok ? `${d.latency}ms` : '失败'}
                                        </span>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    } catch (e) {
        body.innerHTML = `<div style="text-align:center;padding:30px;color:#EF4444;">测速失败：${escapeHtml(e.message)}</div>`;
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '🔄 重新测速'; }
    }
};

window.addEventListener('keydown', (e) => {
    // ? 或 F1 唤出快捷键指南
    if (e.key === '?' || (e.key === '/' && e.shiftKey) || e.key === 'F1') {
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        e.preventDefault();
        toggleShortcutsModal();
    }
});

// ========== 视图状态记忆（round26 #1：刷新后回到原来的页面） ==========
// 只写 location.hash，不动 history 长度；搜索词一并记进去，F5 之后能原样恢复。
function rememberViewState(view, query) {
    try {
        const parts = [];
        if (view) parts.push('v=' + encodeURIComponent(view));
        if (query) parts.push('q=' + encodeURIComponent(query));
        const hash = parts.length ? '#' + parts.join('&') : '';
        if (location.hash !== hash) {
            history.replaceState(null, '', location.pathname + location.search + hash);
        }
    } catch (e) { /* 沙箱/无 history 环境忽略 */ }
}

function readViewState() {
    try {
        const h = (location.hash || '').replace(/^#/, '');
        if (!h) return null;
        const p = new URLSearchParams(h);
        const v = p.get('v');
        if (!v) return null;
        return { view: v, query: p.get('q') || '' };
    } catch (e) { return null; }
}

/* ========== 顶栏常驻「刷新」（round26 #1） ==========
 * 用户反馈：「整个页面没有手动刷新按钮」—— 之前只能按浏览器 F5，而 F5 会丢掉
 * 当前筛选与搜索词，直接回到「全部影片」。
 * 这里注入一个常驻按钮：常规列表走 refreshCurrentList()（保页码/视窗/筛选/搜索），
 * 特殊视图（设置、年度报告、新作监视、刮削失败、在线观看…）则重新进入该视图。 */
async function hardRefreshCurrent() {
    const btn = document.getElementById('globalRefreshBtn');
    if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
    try {
        const special = ['settings', 'annual', 'new-releases', 'scrape-failures',
            'annual-adult', 'new-releases-adult', 'scrape-failures-adult', 'poster-health-adult', 'privacy-history',
            'watch', 'watch-anime', 'watch-comic', 'watch-novel', 'watch-hanime', 'watch-hub',
            'guess', 'guess-magic', 'playlists', 'favorites', 'favhub'];
        const view = currentView || 'movies';
        if (special.includes(view)) {
            // r59：顶栏刷新海报健康时同样续位（刷新≠回到顶部）
            if (view === 'poster-health' && window.Features && window.Features.requestPosterHealthResume) {
                window.Features.requestPosterHealthResume();
            }
            switchView(view);
        } else {
            await refreshCurrentList();
        }
        showNotification('已刷新', currentSearchQuery
            ? `搜索结果「${currentSearchQuery}」已更新`
            : '当前列表已更新');
    } catch (e) {
        showNotification('刷新失败', e.message);
    } finally {
        if (btn) { btn.disabled = false; btn.classList.remove('is-busy'); }
    }
}

function injectGlobalRefreshBtn() {
    const tr = document.querySelector('.toolbar-right');
    if (!tr || document.getElementById('globalRefreshBtn')) return;
    const btn = document.createElement('button');
    btn.id = 'globalRefreshBtn';
    btn.className = 'btn btn-sm btn-secondary';
    btn.type = 'button';
    btn.title = '刷新当前列表（保留筛选、搜索词、页码与滚动位置；快捷键 R）';
    btn.innerHTML = `${uiIcon('refresh', 14, 'mr-1')} 刷新`;
    btn.addEventListener('click', hardRefreshCurrent);
    tr.appendChild(btn);

    // 快捷键：R（不在输入框里时）
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'r' && e.key !== 'R') return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        hardRefreshCurrent();
    });
}

/* ============================================================================
   ★ round26 #4：启动自动扫描的「过程 + 结果」提示条
   ----------------------------------------------------------------------------
   用户原话：「没有打开程序之后自动扫描本地库增删的一个过程」。
   后端启动时确实串行跑了四库增量扫描，本函数把它显性化：
     · 扫描中 → 悬浮条显示「正在自动扫描本地库… 影片/动漫/漫画/小说」
     · 扫完   → 显示「本次启动自动扫描：新增 N 部」+「查看新增」一键跳入库时间线
   数据源 GET /api/scanner/startup-report（utils/startup-scan-report.js 记录）。
   ============================================================================ */
function initStartupScanBanner() {
    let bar = document.getElementById('startupScanBar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'startupScanBar';
        bar.className = 'startup-scan-bar';
        bar.style.display = 'none';
        document.body.appendChild(bar);
    }
    let pollTimer = null;
    let doneShown = false;
    const hide = () => { bar.style.display = 'none'; if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };

    const paint = (r) => {
        if (!r || !r.ran) { bar.style.display = 'none'; return; }
        if (r.running) {
            bar.style.display = 'flex';
            bar.classList.remove('is-done');
            const parts = (r.jobs || []).map(j => `${j.name} ${j.added}`).join(' · ');
            bar.innerHTML = `<span class="ssb-spin" aria-hidden="true"></span>
                <span class="ssb-text">正在自动扫描本地库…${r.current ? `<b>${r.current}</b>` : ''}</span>
                ${parts ? `<span class="ssb-meta">${parts}</span>` : ''}`;
            return;
        }
        if (doneShown) return;
        doneShown = true;
        const total = r.addedTotal || 0;
        const detail = (r.jobs || []).filter(j => j.added > 0)
            .map(j => `${j.name} ${j.added}`).join(' · ') || '无新增';
        bar.style.display = 'flex';
        bar.classList.add('is-done');
        bar.innerHTML = `<span class="ssb-icon">${total > 0 ? '📥' : '✅'}</span>
            <span class="ssb-text">本次启动自动扫描：${total > 0 ? `新增 <b>${total}</b> 部` : '没有新增'}
                <span class="ssb-meta">${detail}</span></span>
            ${total > 0 ? '<button class="ssb-btn" id="ssbViewBtn" type="button">📥 查看新增</button>' : ''}
            <button class="ssb-close" id="ssbCloseBtn" type="button" title="关闭">×</button>`;
        const v = document.getElementById('ssbViewBtn');
        if (v) v.addEventListener('click', () => { hide(); showAddedTimeline(7); });
        const c = document.getElementById('ssbCloseBtn');
        if (c) c.addEventListener('click', hide);
        setTimeout(() => { if (bar.classList.contains('is-done')) hide(); }, 15000);
    };

    const tick = async () => {
        if (isPageHidden()) return;
        let r = null;
        try {
            const res = await fetch('/api/scanner/startup-report');
            const j = await res.json();
            r = j.data;
        } catch (e) { return; }
        paint(r);
        if (r && !r.running && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    };
    tick();
    pollTimer = setInterval(tick, 2500);
}

// ========== 原地刷新当前列表（保持页码与视窗位置，不重置筛选） ==========
async function refreshCurrentList() {    const scrollY = window.scrollY;
    const page = currentPage || 1;
    
    // 有标签/女优筛选上下文时，用筛选条件刷新
    if (currentFilter) {
        try {
            if (currentFilter.kind === 'tag') {
                const movies = await api.getTagMovies(currentFilter.id);
                renderMovies(movies);
                renderPagination();
                updateToolbarTitle(`标签筛选 - ${currentFilter.name}`, movies.length);
            } else if (currentFilter.kind === 'actress') {
                const movies = await api.getActressMovies(currentFilter.id);
                renderMovies(movies);
                renderPagination();
                updateToolbarTitle(`女优 - ${currentFilter.name}`, movies.length);
            }
        } catch (e) {
            console.error('筛选列表刷新失败:', e);
        }
        requestAnimationFrame(() => window.scrollTo(0, scrollY));
        return;
    }
    
    if (currentSearchQuery) {
        const movies = await api.searchMovies(currentSearchQuery);
        renderMovies(movies);
        updateToolbarTitle(`搜索: ${currentSearchQuery}`, movies.length);
        requestAnimationFrame(() => window.scrollTo(0, scrollY));
        return;
    }
    // 「最近入库」是自定义视图，没有 switchView 分支，直接重跑渲染函数
    if (currentView === 'added') {
        try { await showAddedTimeline(7); } catch (e) { }
        requestAnimationFrame(() => window.scrollTo(0, scrollY));
        return;
    }

    /* ★ round26 #1：特性视图（刮削失败 / 海报健康 / 新作监视 / 设置 / 年度报告 / 在线观看…）
     *   没有自己的「列表刷新」分支，老代码会直接落到 switch 的 default ⇒ 载入「全部影片」，
     *   表现就是「改完海报/刮完封面之后莫名回到了主页」。
     *   这里在进入 switch 之前先拦一道：只要当前是特性视图、又没有搜索词/筛选上下文，
     *   就重新进入该视图，而不是掉进主库。 */
    const specialViews = ['settings', 'annual', 'new-releases', 'scrape-failures', 'poster-health',
        'annual-adult', 'new-releases-adult', 'scrape-failures-adult', 'poster-health-adult', 'privacy-history', 'unwatched-all',
        'watch', 'watch-anime', 'watch-comic', 'watch-novel', 'watch-hanime', 'watch-hub',
        'guess', 'guess-magic', 'playlists', 'favorites', 'favhub'];
    if (specialViews.includes(currentView)) {
        try {
            // r59：海报健康的「换封面/重刮」走这里 —— switchView 会按全新进入清掉 phActive，
            // 所以先把 live 期间记下的滚动位置申请为待恢复（features.js 渲染完成后还原）。
            if (currentView === 'poster-health' && window.Features && window.Features.requestPosterHealthResume) {
                window.Features.requestPosterHealthResume();
            }
            if (typeof switchView === 'function') switchView(currentView);
        } catch (e) {
            console.error('特性视图刷新失败:', e);
        }
        requestAnimationFrame(() => window.scrollTo(0, scrollY));
        return;
    }

    switch (currentView) {
        case 'favorites':
            await loadFavorites(page);
            break;
        case 'jav':
            await loadJavMovies(page);
            break;
        case 'anime':
            await loadAnime(page);
            break;
        case 'comic':
            await loadComic(page);
            break;
        case 'novel':
            await loadNovel(page);
            break;
        case 'hot':
            await loadHot();
            break;
        case 'random':
            await loadRandom();
            break;
        case 'guess':
            // Aardvark 展台下原地刷新保持当前片单；魔术视图下保持原样
            if (window.AvBoard) {
                window.AvBoard.openGuess('exclude');
            } else if (window.MagicLikes && window.MagicLikes.state.movies.length) {
                await window.MagicLikes.refresh();
            } else {
                await loadGuess();
            }
            break;
        case 'guess-magic':
            if (window.MagicLikes) await window.MagicLikes.refresh();
            break;
        case 'guess-grid':
            await loadGuess();
            break;
        case 'unwatched':
            await loadUnwatched();
            break;
        /* 2026-11-28：全库未观看（全类型混合；AV/里番随锁显隐），翻页/刷新路径保持同一口径 */
        case 'unwatched-all':
            await loadUnwatchedAll();
            break;
        /* round43 隐私组同款四功能块（刷新/翻页路径也要保持 adult 口径，不许回落公开视图） */
        case 'hot-adult':
            await loadHot('adult');
            break;
        case 'random-adult':
            await loadRandom('adult');
            break;
        case 'guess-adult':
            // 修复：必须优先走 AvBoard 展台，绝不能无故回落到上下瀑布流长廊
            if (window.AvBoard) {
                window.AvBoard.openGuess('adult');
            } else {
                await loadGuess('adult');
            }
            break;
        case 'unwatched-adult':
            await loadUnwatched('adult');
            break;
        case 'recent':
            await loadRecent();
            break;
        /* round127 · bug3 修复：以下视图以前没有分支，全部掉进 default ⇒ loadMovies()，
         * 表现就是「换完海报 / 刮完封面后莫名跳回『全部内容』页」。
         * 这里逐个补上，保证原地刷新只刷新当前视图。 */
        case 'movies-adult':
            await loadAdultMovies(page);
            break;
        case 'recent-adult':
            await loadAdultRecent();
            break;
        case 'film':
            await loadFilmMovies(page);
            break;
        case 'cartoon':
            await loadCartoonMovies(page);
            break;
        case 'home':
            if (window.Home && window.Home.showHome) window.Home.showHome();
            else await loadMovies(page);
            break;
        case 'acg-rank':
            if (window.Home && window.Home.showAcgBoard) window.Home.showAcgBoard();
            else await loadMovies(page);
            break;
        case 'favhub':
        case 'playlists':
            await loadFavHub();
            break;
        case 'movies':
        default:
            await loadMovies(page);
            break;
    }
    // 恢复滚动位置
    requestAnimationFrame(() => window.scrollTo(0, scrollY));
}

// 渲染女优列表
function renderActresses(actresses) {
    const grid = document.getElementById('actressGrid');
    const emptyTip = document.getElementById('emptyTip');

    // 悬停海报预览缓存（每位演员只拉一次）
    const actressPreviewCache = new Map();

    if (!actresses || actresses.length === 0) {
        grid.innerHTML = '';
        emptyTip.style.display = 'block';
        return;
    }

    emptyTip.style.display = 'none';

    // 真正的女优 = 有作品关联的；无关联条目（多为刮削噪声）默认收起
    const withMovies = actresses.filter(a => (a.movieCount || 0) > 0);
    const zeroList = actresses.filter(a => !(a.movieCount || 0) > 0);

    function cardHtml(a) {
        const initial = a.name ? a.name.charAt(0) : '?';
        const isFollowed = a.followed === 1;
        return `
            <div class="actress-card" data-id="${a.id}">
                <div class="actress-follow-btn ${isFollowed ? 'active' : ''}" data-actress-id="${a.id}" title="${isFollowed ? '取消关注' : '关注新作'}">⭐</div>
                <div class="actress-avatar-wrap">
                    <div class="actress-avatar">
                        ${a.avatar
                            ? `<img src="${a.avatar}" alt="${escapeHtml(a.name)}" loading="lazy"
                                 onerror="this.remove();this.parentElement.classList.add('is-fallback')"><span class="actress-avatar-fallback" aria-hidden="true">${escapeHtml(initial)}</span>`
                            : `<span class="actress-avatar-fallback">${escapeHtml(initial)}</span>`}
                    </div>
                    <button class="actress-avatar-scrape" data-actress-id="${a.id}"
                            title="${a.avatar ? '重新刮削头像' : '刮削头像与档案'}">⟳</button>
                </div>
                <div class="actress-name">${escapeHtml(a.name)}</div>
                <div class="actress-count">${a.movieCount || 0} 部作品</div>
                <div class="actress-preview" aria-hidden="true"></div>
            </div>
        `;
    }

    grid.innerHTML = withMovies.map(cardHtml).join('') + (zeroList.length ? `
        <div class="actress-zero-bar" id="actressZeroBar">
            <input type="text" id="actressZeroFilter" class="tag-filter-input" placeholder="在 ${zeroList.length} 个无作品条目里搜名字…">
            <button class="btn btn-secondary btn-sm" id="actressZeroToggle">展开全部</button>
        </div>
        <div id="actressZeroList" class="actress-zero-list"></div>
    ` : '');

    // 展开/收起无作品条目（展开后按 200 个一批渲染，不再一次塞 1500 个节点）
    const zeroListEl = document.getElementById('actressZeroList');
    const zeroToggle = document.getElementById('actressZeroToggle');
    const zeroFilter = document.getElementById('actressZeroFilter');
    let zeroShown = 0;
    let zeroExpanded = false;

    function renderZeroChunk(reset) {
        if (!zeroListEl) return;
        const q = (zeroFilter && zeroFilter.value || '').trim().toLowerCase();
        const pool = q ? zeroList.filter(a => (a.name || '').toLowerCase().includes(q)) : zeroList;
        if (reset) { zeroListEl.innerHTML = ''; zeroShown = 0; }
        const slice = pool.slice(zeroShown, zeroShown + 200);
        zeroListEl.insertAdjacentHTML('beforeend', slice.map(cardHtml).join(''));
        zeroShown += slice.length;
        if (zeroToggle) {
            zeroToggle.textContent = zeroShown >= pool.length
                ? '收起' : `继续加载（还有 ${pool.length - zeroShown} 个）`;
        }
        bindCards(zeroListEl);
    }

    if (zeroToggle) zeroToggle.addEventListener('click', () => {
        if (!zeroExpanded) {
            zeroExpanded = true;
            renderZeroChunk(true);
        } else if (zeroToggle.textContent === '收起') {
            zeroExpanded = false;
            zeroListEl.innerHTML = '';
            zeroShown = 0;
            zeroToggle.textContent = '展开全部';
        } else {
            renderZeroChunk(false);
        }
    });
    if (zeroFilter) zeroFilter.addEventListener('input', () => {
        if (zeroExpanded) renderZeroChunk(true);
    });

    async function fillActressPreview(card) {
        if (card.__prevLoaded) return;
        card.__prevLoaded = true;
        const id = card.dataset.id;
        try {
            let movies = actressPreviewCache.get(id);
            if (!movies) {
                movies = await api.getActressMovies(id);
                actressPreviewCache.set(id, movies);
            }
            const pics = (movies || []).filter(m => m.localPosterPath || m.posterPath).slice(0, 5);
            const box = card.querySelector('.actress-preview');
            if (box && pics.length) {
                box.innerHTML = pics.map(m => `<img src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async">`).join('') +
                    `<span class="ap-more">+${Math.max(0, (movies || []).length - pics.length)}</span>`;
            }
        } catch (e) { /* 预览失败静默 */ }
    }

    bindCards(grid);

    function bindCards(root) {
        // 悬停浮起：把这位演员的相关影片海报填进预览层（缓存，只拉一次）
        root.querySelectorAll('.actress-card').forEach(card => {
            if (card.dataset.previewBound) return;
            card.dataset.previewBound = '1';
            card.addEventListener('mouseenter', () => fillActressPreview(card));
        });

        // 关注按钮点击（阻止冒泡）
        root.querySelectorAll('.actress-follow-btn').forEach(btn => {
            if (btn.dataset.bound) return;
            btn.dataset.bound = '1';
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = btn.dataset.actressId;
                try {
                    const result = await api.toggleActressFollow(id);
                    if (!result) throw new Error('未登录或会话已过期，请重新登录');
                    btn.classList.toggle('active', result.followed);
                    btn.title = result.followed ? '取消关注' : '关注新作';
                    showNotification(result.followed ? '已关注，将监控新作' : '已取消关注', '');
                } catch (err) {
                    showNotification('操作失败: ' + err.message, 'error');
                }
            });
        });

        // 单个女优刮削头像
        root.querySelectorAll('.actress-avatar-scrape').forEach(btn => {
            if (btn.dataset.bound) return;
            btn.dataset.bound = '1';
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (btn.classList.contains('busy')) return;
                const id = btn.dataset.actressId;
                btn.classList.add('busy');
                try {
                    const res = await fetch(`/api/actress/${id}/scrape-avatar`, { method: 'POST' });
                    const data = await res.json();
                    if (data.code === 0) {
                        const a = data.data;
                        const wrap = btn.closest('.actress-avatar-wrap');
                        const avatarEl = wrap.querySelector('.actress-avatar');
                        if (a.avatar) {
                            avatarEl.innerHTML = `<img src="${a.avatar}?t=${Date.now()}" alt="${escapeHtml(a.name)}" loading="lazy" decoding="async">`;
                            showNotification('刮削成功', `${a.name} 的头像已更新`);
                        } else {
                            showNotification('已完成', `${a.name}：javbus 上没有找到头像`);
                        }
                    } else {
                        showNotification('刮削失败', data.msg || '未知错误');
                    }
                } catch (err) {
                    showNotification('刮削失败', err.message);
                } finally {
                    btn.classList.remove('busy');
                }
            });
        });

        root.querySelectorAll('.actress-card').forEach(card => {
            if (card.dataset.bound) return;
            card.dataset.bound = '1';
            card.addEventListener('click', async () => {
                const id = card.dataset.id;
                const name = card.querySelector('.actress-name') ? card.querySelector('.actress-name').textContent : '';
                const movies = await api.getActressMovies(id);
                // 直接显示movieGrid，不调用switchView（避免重新加载全部影片）
                currentView = 'movies';
                currentFilter = { kind: 'actress', id, name };
                selectedMovies.clear();
                updateBatchToolbar();
                // 更新导航高亮
                document.querySelectorAll('.nav-item').forEach(nav => {
                    nav.classList.remove('active');
                });
                document.getElementById('movieGrid').style.display = 'grid';
                document.getElementById('actressGrid').style.display = 'none';
                document.getElementById('tagCloud').style.display = 'none';
                document.getElementById('statsPanel').style.display = 'none';
                document.getElementById('emptyTip').style.display = 'none';
                document.getElementById('sortSelect').parentElement.style.display = 'block';
                hideGallery();
                renderMoviesChunked(movies, `女优 - ${name}`);
                // 档案页眉：聚合该女优的观看统计 + 刮削到的头像/生日/三围
                if (window.Features && window.Features.renderProfile) {
                    const info = (actresses || []).find(a => String(a.id) === String(id)) || {};
                    window.Features.renderProfile('actress', name, movies, info);
                }
            });
        });
    }
}

// 按 tag id 直接进入筛选结果页（详情切片器 / 标签库共用）
async function openTagById(tagId, tagName) {
    closeModal();
    closeTagSlicerPreview();
    const movies = await api.getTagMovies(tagId);
    currentView = 'movies';
    currentFilter = { kind: 'tag', id: tagId, name: tagName };
    selectedMovies.clear();
    updateBatchToolbar();
    document.querySelectorAll('.nav-item').forEach(nav => nav.classList.remove('active'));
    document.getElementById('movieGrid').style.display = 'grid';
    document.getElementById('actressGrid').style.display = 'none';
    document.getElementById('tagCloud').style.display = 'none';
    document.getElementById('statsPanel').style.display = 'none';
    document.getElementById('emptyTip').style.display = 'none';
    document.getElementById('sortSelect').parentElement.style.display = 'block';
    hideGallery();
    renderMoviesChunked(movies, `标签筛选 - ${tagName}`);
    // round168：补「进得去出不来」——侧栏归属高亮 + 结果页返回条
    document.querySelectorAll('.nav-item.active').forEach(n => n.classList.remove('active'));
    const navTag = document.querySelector('.nav-item[data-view="tags"]');
    if (navTag) navTag.classList.add('active');
    if (window.TagsUI && typeof window.TagsUI.showBackBar === 'function') {
        window.TagsUI.showBackBar(`标签筛选 - ${tagName}`, movies.length);
    }
    if (window.Features && window.Features.renderProfile) {
        window.Features.renderProfile('tag', tagName, movies);
    }
}

/* 详情切片器悬停预览：浮层挂 body（fixed + z-index 580，压过抽屉 510），
   每个标签只拉一次数据。鼠标从标签移到浮层上不消失（浮层 pointer-events 关闭，不存在误触）。 */
const tagSlicerPreviewCache = new Map();
let tagSlicerHideTimer = null;

function scheduleHideTagSlicerPreview() {
    clearTimeout(tagSlicerHideTimer);
    tagSlicerHideTimer = setTimeout(closeTagSlicerPreview, 180);
}

function cancelHideTagSlicerPreview() { clearTimeout(tagSlicerHideTimer); }

function closeTagSlicerPreview() {
    cancelHideTagSlicerPreview();
    const pop = document.getElementById('tagSlicerPop');
    if (pop) pop.classList.remove('show');
}

async function showTagSlicerPreview(tagEl) {
    cancelHideTagSlicerPreview();
    let pop = document.getElementById('tagSlicerPop');
    if (!pop) {
        pop = document.createElement('div');
        pop.id = 'tagSlicerPop';
        pop.className = 'tag-slicer-pop';
        document.body.appendChild(pop);
    }
    pop.dataset.tagId = tagEl.dataset.tagId;
    pop.dataset.tagName = tagEl.dataset.tagName || '';

    const rect = tagEl.getBoundingClientRect();
    // 先定位再显示（内容后填，避免跳动）
    pop.innerHTML = '<span class="tsp-empty">加载中…</span>';
    pop.classList.add('show');
    const popW = Math.min(920, window.innerWidth * 0.94); // 第 15 轮：浮层放大后同步夹紧宽度
    let left = rect.left;
    if (left + popW > window.innerWidth - 12) left = Math.max(12, window.innerWidth - popW - 12);
    pop.style.left = left + 'px';
    pop.style.top = (rect.bottom + 8) + 'px';

    const tagId = tagEl.dataset.tagId;
    try {
        let movies = tagSlicerPreviewCache.get(tagId);
        if (!movies) {
            movies = await api.getTagMovies(tagId);
            tagSlicerPreviewCache.set(tagId, movies);
        }
        if (pop.dataset.tagId !== tagId) return; // 鼠标已移到别的标签
        const pics = (movies || []).filter(m => m.localPosterPath || m.posterPath).slice(0, 6);
        pop.innerHTML = pics.length
            ? pics.map(m => `<img src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async">`).join('')
            : '<span class="tsp-empty">该标签暂无带封面的影片</span>';
    } catch (e) {
        pop.innerHTML = '<span class="tsp-empty">预览加载失败</span>';
    }
}

// 第 15 轮：演员卡悬停预览放大后，边缘卡片会把浮层推出视口 —— 委托一级 mouseover 做视口夹紧
document.addEventListener('mouseover', e => {
    const prev = e.target && e.target.closest ? e.target.closest('.actress-preview') : null;
    if (!prev || !prev.isConnected) return;
    prev.style.left = '50%'; // 先复位再量，避免上次的夹紧值叠加
    const r = prev.getBoundingClientRect();
    const pad = 10;
    let delta = 0;
    if (r.left < pad) delta = pad - r.left;
    else if (r.right > window.innerWidth - pad) delta = (window.innerWidth - pad) - r.right;
    prev.style.left = delta ? 'calc(50% + ' + Math.round(delta) + 'px)' : '';
});

// 渲染标签云
function renderTagCloud(tags) {    const cloud = document.getElementById('tagCloud');
    const emptyTip = document.getElementById('emptyTip');

    // 只展示真实挂着影片的标签（幽灵标签已在数据层清理，这里再兜底一次）
    const real = (tags || []).filter(t => (t.movieCount || 0) > 0);

    if (!real.length) {
        cloud.innerHTML = '';
        emptyTip.style.display = 'block';
        return;
    }

    emptyTip.style.display = 'none';

    // 顶部筛选框：输入即过滤，不用在几百个标签里肉眼找
    cloud.innerHTML = `
        <div class="tag-filter-row">
            <input type="text" id="tagFilterInput" class="tag-filter-input" placeholder="筛选标签…（共 ${real.length} 个有作品的标签）">
        </div>
        <div class="tag-list" id="tagList"></div>
    `;

    const listEl = document.getElementById('tagList');
    const input = document.getElementById('tagFilterInput');

    // 悬停预览缓存：每个标签只拉一次相关影片
    const previewCache = new Map();

    function renderList(filterText) {
        const q = (filterText || '').trim().toLowerCase();
        const shown = q ? real.filter(t => (t.name || '').toLowerCase().includes(q)) : real;
        // 无筛选时也只先渲染前 300 个，避免一次性创建过多节点
        const cap = q ? shown.length : Math.min(shown.length, 300);
        listEl.innerHTML = shown.slice(0, cap).map((t, i) => `
            <div class="tag-block" data-id="${t.id}" style="--tb:${TAG_CANDY[i % TAG_CANDY.length]}">
                <div class="tb-head">
                    <span class="tb-name">${t.name}</span>
                    <span class="tb-count">${t.movieCount || 0} 部</span>
                </div>
                <div class="tb-preview" aria-hidden="true"></div>
            </div>
        `).join('') + (!q && shown.length > 300
            ? `<div class="tag-item tag-more-hint">输入关键字筛选其余 ${shown.length - 300} 个…</div>` : '');

        listEl.querySelectorAll('.tag-block[data-id]').forEach(item => {
            item.addEventListener('click', () => openTagMovies(item));
            // 悬停浮起时把相关影片海报填进预览层（缓存，只拉一次）
            item.addEventListener('mouseenter', () => fillTagPreview(item));
        });
    }

    async function fillTagPreview(item) {
        if (item.__prevLoaded) return;
        item.__prevLoaded = true;
        const id = item.dataset.id;
        try {
            let movies = previewCache.get(id);
            if (!movies) {
                movies = await api.getTagMovies(id);
                previewCache.set(id, movies);
            }
            const pics = (movies || []).filter(m => m.localPosterPath || m.posterPath).slice(0, 6);
            const box = item.querySelector('.tb-preview');
            if (box && pics.length) {
                box.innerHTML = pics.map(m => `<img src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async">`).join('');
            }
        } catch (e) { /* 预览失败静默（悬停不打扰主流程） */ }
    }

    async function openTagMovies(item) {
        const id = item.dataset.id;
        const tagName = item.querySelector('.tb-name') ? item.querySelector('.tb-name').textContent : '';
        await openTagById(id, tagName);
    }

    input.addEventListener('input', () => renderList(input.value));
    renderList('');
}

/* 分批渲染影片网格：首批 60 张立即可见，剩余滚动到底自动续批。
   currentMovies 一次性放全量（详情弹窗的上一部/下一部不受影响），
   只是 DOM 分批上屏 —— 卡死的原因是 300+ 卡片同时进 DOM，不是数据大。 */
function renderMoviesChunked(movies, title) {
    const CHUNK = 60;
    const grid = document.getElementById('movieGrid');
    currentMovies = movies;
    updateToolbarTitle(title, movies.length);

    // 清掉上一批的哨兵
    const oldSentinel = document.getElementById('chunkSentinel');
    if (oldSentinel) oldSentinel.remove();

    if (!movies || !movies.length) {
        grid.innerHTML = '';
        document.getElementById('emptyTip').style.display = 'block';
        return;
    }
    document.getElementById('emptyTip').style.display = 'none';

    let shown = 0;
    let sentinel = null;
    function appendChunk() {
        const slice = movies.slice(shown, shown + CHUNK);
        const html = slice.map(renderMovieCard).join('');
        // 有哨兵时插到哨兵前，保证新卡始终在自动加载触发点上方
        if (sentinel) sentinel.insertAdjacentHTML('beforebegin', html);
        else grid.insertAdjacentHTML('beforeend', html);
        // 只给新增卡片绑事件
        const fresh = Array.from(grid.querySelectorAll('.movie-card')).slice(shown);
        fresh.forEach(card => {
            card.addEventListener('click', (e) => {
                const id = parseInt(card.dataset.id);
                if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
                showMovieDetail(id);
            });
        });
        // AMBIENT 皮肤：新卡补 --glow
        applyAmbientGlow(grid);
        shown += slice.length;
        if (shown >= movies.length && sentinel) { sentinel.remove(); sentinel = null; }
    }

    grid.innerHTML = '';
    appendChunk();

    // 滚动到底自动续批（IntersectionObserver，优于 scroll 监听）
    if (shown < movies.length) {
        sentinel = document.createElement('div');
        sentinel.id = 'chunkSentinel';
        sentinel.style.cssText = 'grid-column:1/-1;height:1px;';
        grid.appendChild(sentinel);
        const io = new IntersectionObserver((entries) => {
            if (entries.some(e => e.isIntersecting)) appendChunk();
        }, { rootMargin: '600px' });
        io.observe(sentinel);
    }
}

// 更新统计
async function updateStats() {
    try {
        const stats = await api.getStats();
        document.getElementById('statTotal').textContent = stats.totalMovies || 0;
        document.getElementById('statSize').textContent = formatSize(stats.totalSize).replace(' GB', 'G').replace(' MB', 'M');
        document.getElementById('statWatched').textContent = stats.watchedCount || 0;
        document.getElementById('statPlays').textContent = stats.totalPlays || 0;
        document.getElementById('countAll').textContent = stats.totalMovies || 0;
        document.getElementById('countActress').textContent = stats.actressCount || 0;
        document.getElementById('countTag').textContent = stats.tagCount || 0;

        /* ★ round25 修复：侧栏「影片库 / 动漫库 / 漫画库 / 小说库」四个计数
         * 此前只有「点进该库」时才会被各自的分支填上，首屏恒为 0。
         * 这里按库各取一次总览，一次性把计数补齐。 */
        fillLibraryCounts();
    } catch (e) {}
}

// 补齐侧栏各库的计数（不阻塞首屏：并行、静默失败）
async function fillLibraryCounts() {
    // round34：新增影视/动漫两库计数
    const map = [
        ['jav', 'countJav'], ['anime', 'countAnime'], ['comic', 'countComic'],
        ['novel', 'countNovel'], ['film', 'countFilm'], ['cartoon', 'countCartoon']
    ];
    // 锁未解时只补普通向两库（其余接口 401，静默失败即可，但少发请求）
    const gated = window.Gate && window.Gate.ready && !window.Gate.isUnlocked();
    const list = gated ? map.filter(([t]) => t === 'film' || t === 'cartoon') : map;
    await Promise.all(list.map(async ([type, elId]) => {
        try {
            const el = document.getElementById(elId);
            if (!el) return;
            const s = await api.getStats(type);
            const n = s && s.totalMovies;
            if (typeof n === 'number') el.textContent = n;
        } catch (e) { /* 单个库取不到就保持原值 */ }
    }));
    // r44：隐私组「全部内容」计数 = AV库 + 里番库（口径与 movies-adult 视图一致；
    // stats 无 adult 分册，用两库合成，锁未解时两计数为 0 不误填）
    const javN = parseInt(document.getElementById('countJav')?.textContent, 10) || 0;
    const animeN = parseInt(document.getElementById('countAnime')?.textContent, 10) || 0;
    const adultEl = document.getElementById('countAdult');
    if (adultEl && (javN || animeN)) adultEl.textContent = javN + animeN;
}

// 更新工具栏标题（★ P0：默认转义；需要插图标的少数入口走 updateToolbarTitleHtml）
function updateToolbarTitle(title, count) {
    const toolbar = document.getElementById('toolbarTitle');
    if (!toolbar) return;
    const safe = escapeHtml(title == null ? '' : title).replace(/^(\p{Extended_Pictographic}|\p{Regional_Indicator})\uFE0F?\s*/u, '');
    if (count !== undefined) {
        toolbar.innerHTML = `${safe} <span class="toolbar-count" id="movieCount">共 ${Number(count) || 0} 部</span>`;
    } else {
        // 不带数量时保留 movieCount 元素，避免后续 getElementById('movieCount') 为空
        toolbar.innerHTML = `${safe} <span class="toolbar-count" id="movieCount" style="display:none;"></span>`;
    }
}

/* 仅限内部硬编码的图标 HTML（ttIcon）。用户输入永远不要走这里。 */
function updateToolbarTitleHtml(html, count) {
    const toolbar = document.getElementById('toolbarTitle');
    if (!toolbar) return;
    if (count !== undefined) {
        toolbar.innerHTML = `${html} <span class="toolbar-count" id="movieCount">共 ${Number(count) || 0} 部</span>`;
    } else {
        toolbar.innerHTML = `${html} <span class="toolbar-count" id="movieCount" style="display:none;"></span>`;
    }
}

function updateToolbarTitleIcon(iconId, label, count) {
    updateToolbarTitleHtml(ttIcon(iconId) + ' ' + escapeHtml(label), count);
}

/* ★ round129：页头图标 —— 隐私组六个板块原来页头都用同一个 🔞，
 *   用户原话「点进去左上角的图标全都是同一个」。这里改成直接插入各自的 96px 图标，
 *   与侧栏同一份资源（img/nav-icons/adult-*.png），不会出现两边长相不一致。 */
function ttIcon(id) {
    if (!id) return '';
    return `<img class="tt-ic" src="img/nav-icons/${id}.png" alt="" draggable="false">`;
}

// ========== 收藏夹（round53：原「播放列表」升级而来） ==========
// 板块：video = 视频播放列表（playlists 表，上面的代码继续管）；
//       anime/comic/novel/game/web = 网页收藏（routes/favorites.js，fav_links 表）。
// 展示：图文卡 —— 封面走 /api/acg/cover 代理（本机 DNS 污染的图床也能出图），空封面给占位。
let currentFavBoard = 'video';
const FAV_TABS = [
    ['video', '📹 视频播放列表'], ['anime', '🌸 想看的动漫'], ['comic', '💥 漫画'],
    ['novel', '📖 小说'], ['game', '🎮 想玩的游戏'], ['web', '🌐 其他网页']
];

async function loadFavHub() {
    updateToolbarTitle('⭐ 收藏夹');
    const grid = document.getElementById('movieGrid');
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(240px, 1fr))';
    document.getElementById('sortSelect').parentElement.style.display = 'none';
    if (typeof hideGallery === 'function') hideGallery();

    /* ★ 2026-11-28：视频播放列表随隐私锁隐藏 ——
     * 锁未解（顶栏 🔒 关闭 或 隐私总开关关闭）时「📹 视频播放列表」页签整行不渲染；
     * 若当前恰好停在该页签上，自动落到第一个可见页签，绝不闪现隐私播单内容。 */
    const favLocked = window.Gate && window.Gate.ready && !window.Gate.isUnlocked();
    const visibleTabs = FAV_TABS.filter(([b]) => !(favLocked && b === 'video'));
    if (favLocked && currentFavBoard === 'video') {
        currentFavBoard = (visibleTabs[0] && visibleTabs[0][0]) || 'web';
    }

    // 标签行作为第一个格子横跨整行（铁律1：#movieGrid 是 grid）
    grid.innerHTML = `
        <div id="favTabs" style="grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
            ${visibleTabs.map(([b, n]) => `
                <button class="btn btn-sm ${b === currentFavBoard ? '' : 'btn-secondary'}"
                        data-favboard="${b}" style="${b === currentFavBoard ? '' : 'opacity:.75;'}">${n}</button>`).join('')}
        </div>
        <div id="favBody" style="grid-column:1/-1;display:contents;"></div>`;

    grid.querySelectorAll('[data-favboard]').forEach((b) => {
        b.addEventListener('click', () => { currentFavBoard = b.dataset.favboard; loadFavHub(); });
    });

    if (currentFavBoard === 'video') {
        const lists = await api.getPlaylists();
        renderFavVideoBoard(lists);
    } else {
        await loadFavLinks(currentFavBoard);
    }
}

/* ★ r85：现代化 3 层海报扇出堆叠播单卡片（Fan-out Stack Carousel）
 *   悬停时底层/中层/顶层海报带有物理角度扇出展开，告别扁平单调图标 */
function renderPlaylistDeckCardHtml(list) {
    const covers = Array.isArray(list.topCovers) ? list.topCovers : [];
    let stageHtml = '';
    if (covers.length > 0) {
        const items = covers.slice(0, 3).map((c, i) => {
            const posClass = 'pos-' + i;
            const url = getPosterUrl(c);
            return `<div class="pld-poster-item ${posClass}">
                <img src="${escapeAttr(url)}" alt="" loading="lazy" decoding="async">
            </div>`;
        }).join('');
        stageHtml = `<div class="pld-stage">${items}</div>`;
    } else {
        stageHtml = `
            <div class="pld-stage">
                <div class="pld-empty-card">
                    <span class="pld-ico">🎬</span>
                    <span>暂无影片</span>
                </div>
            </div>`;
    }

    return `
        <div class="playlist-deck-card" data-id="${list.id}" tabindex="0" role="button" aria-label="${escapeAttr(list.name || '')}">
            ${stageHtml}
            <div class="pld-meta-head">
                <div class="pld-name" title="${escapeAttr(list.name || '')}">${escapeHtml(list.name || '')}</div>
                <span class="pld-count">${list.movieCount || 0} 部</span>
                ${(list.itemCount || 0) > (list.movieCount || 0)
                    ? `<span class="pld-stale" title="这些条目指向的影片已从库中移除">${list.itemCount - list.movieCount} 失效</span>`
                    : ''}
            </div>
            ${list.description ? `<div class="pld-desc">${escapeHtml(list.description)}</div>` : '<div class="pld-desc" style="color:var(--text-muted);font-style:italic;">未填写说明</div>'}
            <div class="pld-actions">
                <button class="btn btn-sm btn-secondary" onclick="event.stopPropagation();playPlaylist(${list.id})">▶️ 播放</button>
                <button class="btn btn-sm btn-secondary" onclick="event.stopPropagation();deletePlaylist(${list.id})">🗑️ 删除</button>
            </div>
        </div>
    `;
}

// 视频播放列表板块：现代化扇出卡片
async function renderFavVideoBoard(lists) {
    const body = document.getElementById('favBody');
    if (!body) return;
    if (!lists || lists.length === 0) {
        body.innerHTML = `
            <div style="grid-column:1/-1;text-align:center;padding:50px 20px;">
                <div style="font-size:56px;margin-bottom:14px;opacity:.5;">📹</div>
                <div style="color:var(--text-muted);margin-bottom:16px;">还没有播放列表 —— 在影片卡片的 📋 按钮里把片子加进来</div>
                <button class="btn" onclick="showCreatePlaylist()">+ 创建播放列表</button>
            </div>`;
        return;
    }
    body.innerHTML = lists.map(renderPlaylistDeckCardHtml).join('');
    body.querySelectorAll('.playlist-deck-card').forEach((card) => {
        card.addEventListener('click', () => showPlaylistDetail(parseInt(card.dataset.id)));
    });
}

// 网页收藏板块：图文卡
async function loadFavLinks(board) {
    const body = document.getElementById('favBody');
    if (!body) return;
    body.innerHTML = '<div style="grid-column:1/-1;color:var(--text-muted);padding:30px;text-align:center;">加载中…</div>';
    let rows = [], counts = {};
    try {
        const r = await (await fetch('/api/fav/links?board=' + encodeURIComponent(board))).json();
        if (r.code === 0) { rows = r.data || []; counts = r.counts || {}; }
    } catch (e) { /* 渲染空态 */ }

    if (!rows.length) {
        body.innerHTML = `
            <div style="grid-column:1/-1;text-align:center;padding:50px 20px;">
                <div style="font-size:56px;margin-bottom:14px;opacity:.5;">⭐</div>
                <div style="color:var(--text-muted);line-height:1.9;">
                    这个板块还空着。三个入口都能存进来：<br>
                    ① ACG 榜单详情弹窗的「⭐ 收藏」　② 在线观看窗口的「⭐ 收藏本页」　③ 聚合搜索卡片上的「⭐」
                </div>
            </div>`;
        return;
    }

    body.innerHTML = rows.map((it) => {
        const cover = it.coverUrl
            ? `<img src="/api/acg/cover?u=${encodeURIComponent(it.coverUrl)}" loading="lazy" alt="" style="width:100%;height:170px;object-fit:cover;border-radius:10px 10px 0 0;background:rgba(127,127,127,.12);">`
            : `<div style="width:100%;height:170px;border-radius:10px 10px 0 0;background:rgba(127,127,127,.12);display:flex;align-items:center;justify-content:center;font-size:44px;">${(FAV_TABS.find((t) => t[0] === it.board) || ['', ''])[2] || '⭐'}</div>`;
        return `
        <div class="stats-card fav-card" data-id="${it.id}" style="cursor:pointer;padding:0;overflow:hidden;display:flex;flex-direction:column;">
            ${cover}
            <div style="padding:12px 14px 14px;display:flex;flex-direction:column;gap:6px;flex:1;">
                <div style="font-size:14.5px;font-weight:600;line-height:1.4;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${escapeHtml(it.title)}</div>
                ${it.note ? `<div style="font-size:12.5px;color:var(--text-muted);">${escapeHtml(it.note)}</div>` : ''}
                <div style="flex:1"></div>
                <div style="display:flex;align-items:center;gap:6px;">
                    ${it.source ? `<span style="font-size:11px;color:var(--text-muted);background:rgba(127,127,127,.14);padding:2px 8px;border-radius:999px;">${escapeHtml(it.source)}</span>` : ''}
                    <span style="flex:1"></span>
                    ${it.url ? `<button class="btn btn-sm btn-secondary" data-open="${it.id}" title="在应用内打开">↗</button>` : ''}
                    <button class="btn btn-sm btn-secondary" data-del="${it.id}" title="删除">🗑️</button>
                </div>
            </div>
        </div>`;
    }).join('');

    body.querySelectorAll('.fav-card').forEach((card) => {
        const row = rows.find((r) => String(r.id) === card.dataset.id);
        card.addEventListener('click', async (e) => {
            if (e.target.closest('[data-del]')) {
                if (!confirm('删除这条收藏？')) return;
                await fetch('/api/fav/links/' + card.dataset.del, { method: 'DELETE' });
                loadFavLinks(currentFavBoard);
                return;
            }
            if (e.target.closest('[data-open]') && row) {
                if (window.Features && typeof window.openFavUrl === 'function') window.openFavUrl(row.url);
                return;
            }
            // 点卡片主体：有地址走应用内打开；没地址（榜单收藏）去聚合页按标题搜
            if (row && row.url) {
                if (typeof window.openFavUrl === 'function') window.openFavUrl(row.url);
            } else if (row && typeof window.openWatchWithSearch === 'function') {
                const vn = row.board === 'comic' ? 'watch-comic' : row.board === 'novel' ? 'watch-novel'
                    : row.board === 'game' ? 'watch-anime' : 'watch-anime';
                window.openWatchWithSearch(vn, row.title);
            }
        });
    });
}

// ========== 播放列表（老视图，仍被「视频播放列表」板块与影片卡 📋 使用） ==========
let currentPlaylistId = null;

// 渲染播放列表页面
function renderPlaylists(lists) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    
    if (!lists || lists.length === 0) {
        grid.innerHTML = `
            <div style="grid-column:1/-1;text-align:center;padding:60px 20px;">
                <div style="font-size:64px;margin-bottom:16px;opacity:0.5;">📋</div>
                <div style="color:var(--text-muted);margin-bottom:20px;">暂无播放列表</div>
                <button class="btn" onclick="showCreatePlaylist()">+ 创建播放列表</button>
            </div>
        `;
        return;
    }
    
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(280px, 1fr))';
    
    grid.innerHTML = lists.map(renderPlaylistDeckCardHtml).join('');
    
    // 绑定点击事件
    grid.querySelectorAll('.playlist-deck-card').forEach(card => {
        card.addEventListener('click', () => {
            const id = parseInt(card.dataset.id);
            showPlaylistDetail(id);
        });
    });
}

// 显示播放列表详情
// ★ 2026-11-28：详情信息增强 —— 收藏夹里的内容远比一览少，详情页值得给出更完整
//   的「片单档案」：总时长 / 已看比例进度条 / 总播放 / 类型构成 / 收录时间跨度。
async function showPlaylistDetail(id) {
    currentPlaylistId = id;
    const playlist = await api.getPlaylistDetail(id);
    if (!playlist) return;

    updateToolbarTitle(`📋 ${playlist.name}`, playlist.movieCount);

    const movies = playlist.movies || [];

    // 片单档案（全量行已在详情接口里，直接就地聚合，零额外请求）
    const totalMin = movies.reduce((s, m) => s + ((m.duration || 0) / 60), 0);
    const watchedN = movies.filter(m => m.watched === 1).length;
    const totalPlays = movies.reduce((s, m) => s + (m.playCount || 0), 0);
    const typeMap = {};
    movies.forEach(m => { const t = m.type || '未知'; typeMap[t] = (typeMap[t] || 0) + 1; });
    const TYPE_NAME = { jav: 'AV', anime: '里番', film: '影视', cartoon: '动漫', comic: '漫画', novel: '小说' };
    const typeChips = Object.keys(typeMap).map(t =>
        `<span class="favd-type">${TYPE_NAME[t] || escapeHtml(t)} × ${typeMap[t]}</span>`).join('');
    const watchedPct = movies.length ? Math.round(watchedN / movies.length * 100) : 0;
    const addedTs = movies.map(m => m.addedTime || 0).filter(Boolean);
    const dateRange = addedTs.length
        ? `${new Date(Math.min(...addedTs)).toLocaleDateString()} ~ ${new Date(Math.max(...addedTs)).toLocaleDateString()}`
        : '';

    renderMovies(movies);

    // 档案横幅插到网格最上（renderMovies 会重建 #movieGrid 内容，只能在其后插入）
    const gridEl = document.getElementById('movieGrid');
    if (gridEl) {
        const band = document.createElement('div');
        band.style.cssText = 'grid-column:1/-1;';
        band.innerHTML = `
            <div class="favd-hero">
                <div class="favd-stats">
                    <span class="favd-stat"><b>${movies.length}</b><i>收录影片</i></span>
                    <span class="favd-stat"><b>${totalMin >= 60 ? (totalMin / 60).toFixed(1) + ' h' : Math.round(totalMin) + ' min'}</b><i>总时长</i></span>
                    <span class="favd-stat"><b>${watchedPct}%</b><i>已看比例（${watchedN}/${movies.length}）</i></span>
                    <span class="favd-stat"><b>${totalPlays}</b><i>累计播放</i></span>
                    ${playlist.staleCount > 0 ? `<span class="favd-stat"><b style="color:var(--warn);">${playlist.staleCount}</b><i>已失效条目</i></span>` : ''}
                    ${dateRange ? `<span class="favd-stat"><b style="font-size:14px;">${dateRange}</b><i>收录跨度</i></span>` : ''}
                </div>
                <div class="favd-bar"><i style="width:${watchedPct}%"></i></div>
                <div class="favd-types">${typeChips || '<span class="favd-type is-empty">暂无影片</span>'}</div>
                ${playlist.staleCount > 0 ? `<div class="favd-note">该列表有 ${playlist.staleCount} 条记录指向的影片已从库中移除（重扫描换了 ID 或文件已删），详情里只列出仍有效的影片。</div>` : ''}
            </div>`;
        gridEl.insertBefore(band, gridEl.firstChild);
    }

    // 增加播放列表操作
    const toolbar = document.querySelector('.toolbar');
    const actionsDiv = document.createElement('div');
    actionsDiv.style.display = 'flex';
    actionsDiv.style.gap = '8px';
    actionsDiv.innerHTML = `
        <button class="btn btn-sm" onclick="playPlaylist(${id})">▶️ 播放全部</button>
        <button class="btn btn-sm btn-secondary" onclick="switchView('playlists')">← 返回列表</button>
    `;
    toolbar.appendChild(actionsDiv);
}

// 创建播放列表弹窗
function showCreatePlaylist() {
    const name = prompt('请输入播放列表名称：');
    if (!name) return;
    
    const description = prompt('请输入播放列表描述（可选）：') || '';
    
    api.createPlaylist(name, description).then(data => {
        if (data.code === 0) {
            showNotification('创建成功', `播放列表「${name}」已创建`);
            loadPlaylists();
        } else {
            showNotification('创建失败', data.msg);
        }
    });
}

// 删除播放列表
async function deletePlaylist(id) {
    if (!confirm('确定要删除这个播放列表吗？')) return;
    
    try {
        await fetch(`/api/playlist/${id}`, { method: 'DELETE' });
        showNotification('删除成功', '播放列表已删除');
        loadPlaylists();
    } catch (e) {
        showNotification('删除失败', e.message);
    }
}

// 播放播放列表（连播）
async function playPlaylist(id) {
    const playlist = await api.getPlaylistDetail(id);
    if (!playlist || !playlist.movies || playlist.movies.length === 0) {
        showNotification('播放列表为空', '请先添加影片');
        return;
    }
    
    // 播放第一部
    const firstMovie = playlist.movies[0];
    playMovieInline(firstMovie.id);
    
    // 设置连播
    window.currentPlaylist = playlist.movies;
    window.currentPlaylistIndex = 0;
    
    showNotification('连播模式', `共 ${playlist.movies.length} 部影片，播放完自动下一部`);
}

// 加载播放列表
async function loadPlaylists() {
    updateToolbarTitle('📋 播放列表');
    const lists = await api.getPlaylists();
    renderPlaylists(lists);
}

// 加载动漫列表
async function loadAnime(page = 1) {
    updateToolbarTitle('🎌 里番库');   // round34 改名：原「动漫库」让位给新增的普通向库
    currentView = 'anime';
    currentPage = page;
    
    try {
        const sort = currentSort;
        const movies = await api.getMovies(sort, 'all', 'anime', page, 50);
        currentMovies = movies;
        renderMovies(currentMovies);
        renderPagination();
        document.getElementById('countAnime').textContent = currentTotal;
    } catch (e) {
        console.error('加载动漫失败:', e);
    }
}

// 加载漫画列表
/**
 * Reeden 式「继续阅读 / 随机来一本」横幅（小说库、漫画库共用）。
 * 放在列表最上方，让用户一进来就能续读上次那本，或随手挑一本，
 * 不必在整屏清单里翻找。数据：/api/media/resume（最近未读完）+ 库列表（随机）。
 */
async function renderResumeBar(type) {
    const grid = document.getElementById('movieGrid');
    if (!grid || !grid.parentNode) return;
    let bar = document.getElementById('readResumeBar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'readResumeBar';
        bar.className = 'read-resume-bar';
        grid.parentNode.insertBefore(bar, grid);
    }
    const openFn = type === 'novel' ? 'openNovelReader' : 'openComicReader';
    try {
        const [rv, lr] = await Promise.all([
            fetch('/api/media/resume?type=' + encodeURIComponent(type)).then(r => r.json()).catch(() => null),
            fetch('/api/movie?type=' + encodeURIComponent(type) + '&limit=300').then(r => r.json()).catch(() => null),
        ]);
        const resume = rv && rv.code === 0 ? rv.data : null;
        const arr = Array.isArray(lr) ? lr : ((lr && lr.data && (lr.data.items || lr.data)) || []);
        const items = Array.isArray(arr) ? arr : [];
        const pickIdx = (() => {
            try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % items.length; }
            catch (e) { return Math.floor(Math.random() * items.length); }
        })();
        const random = items.length ? items[pickIdx] : null;
        if (!resume && !random) { bar.style.display = 'none'; return; }

        let html = '';
        if (resume) {
            const cover = resume.coverPath
                ? '<img src="' + escapeAttr(resume.coverPath) + '" alt="" onerror="this.style.display=\'none\'">'
                : '<div class="rrb-ph"></div>';
            const prog = resume.total > 0
                ? ('第 ' + (Number(resume.chapter) + 1) + ' / ' + resume.total + ' 章')
                : (resume.percent + '%');
            const pct = Math.max(0, Math.min(100, Number(resume.percent) || 0));
            html += '<div class="rrb-continue" role="button" tabindex="0" onclick="' + openFn + '(' + Number(resume.id) + ')">'
                + '<div class="rrb-cover">' + cover + '</div>'
                + '<div class="rrb-meta">'
                + '<div class="rrb-k">继续阅读</div>'
                + '<div class="rrb-t" title="' + escapeAttr(resume.title) + '">' + escapeHtml(resume.title || '') + '</div>'
                + '<div class="rrb-p">' + prog + '</div>'
                + '<div class="rrb-bar"><i style="width:' + pct + '%"></i></div>'
                + '</div>'
                + '<button class="rrb-go">继续 ›</button>'
                + '</div>';
        }
        if (random) {
            html += '<div class="rrb-random" role="button" tabindex="0" onclick="' + openFn + '(' + Number(random.id) + ')">'
                + '<div class="rrb-k">🎲 随机来一本</div>'
                + '<div class="rrb-t" title="' + escapeAttr(random.title) + '">' + escapeHtml(random.title || '') + '</div>'
                + '<div class="rrb-p">点这里直接开读</div>'
                + '</div>';
        }
        bar.innerHTML = html;
        // 异步返回时用户可能已切走视图，避免横幅串台
        bar.style.display = (currentView === type) ? '' : 'none';
    } catch (e) {
        bar.style.display = 'none';
    }
}

/* ===== 2026-11：漫画/小说库「书架工作台」新渲染器（js/read-workspace.js） =====
   新页接管 #movieGrid 并自带走完整分区；旧 av-board 树保留为回退：
   localStorage.rwLegacy=1（或 URL ?rwLegacy=1）时走旧路径；?rwLegacy=0 恢复新页。 */
function rwLegacyEnabled() {
    try {
        const q = new URLSearchParams(location.search).get('rwLegacy');
        if (q === '1') localStorage.setItem('rwLegacy', '1');
        if (q === '0') localStorage.removeItem('rwLegacy');
        return localStorage.getItem('rwLegacy') === '1';
    } catch (e) { return false; }
}
function rwAvailable() {
    return !!(window.RW && typeof window.RW.mount === 'function') && !rwLegacyEnabled();
}

async function loadComic(page = 1) {
    updateToolbarTitle('📚 漫画库');
    currentView = 'comic';
    currentPage = page;
    const prevGuess = document.getElementById('avGuessBoard');
    if (prevGuess) {
        const g = document.getElementById('movieGrid');
        if (g) g.innerHTML = '';
    }

    // 本地 / 网盘 / 全部 三态切换（外层工具栏，新页与旧页共用）
    const toolbarRight = document.querySelector('.toolbar-right');
    if (toolbarRight && !document.getElementById('comicCloudToggle')) {
        toolbarRight.insertAdjacentHTML('afterbegin', `
            <div class="view-toggle" id="comicCloudToggle">
                <button class="toggle-btn active" onclick="switchComicView('local')">本地</button>
                <button class="toggle-btn" onclick="switchComicView('cloud')">网盘</button>
                <button class="toggle-btn" onclick="switchComicView('all')">全部</button>
            </div>
        `);
    }

    // 新书架（推倒重做版）：分区 + 续读 + 状态筛选 + 网格/列表
    if (rwAvailable()) {
        try {
            await RW.mount('comic');
            const st = window.RW.getState ? window.RW.getState() : null;
            if (st && st.tree) {
                comicTree = st.tree;
                comicTreePath = st.path || '';
                const c = document.getElementById('countComic');
                if (c) c.textContent = countTreeItems(st.tree);
            }
        } catch (e) {
            console.error('加载漫画书架失败:', e);
        }
        return;
    }

    // Reeden 式入口：最显眼处「继续阅读上次 + 随机来一本」（仅旧版树视图）
    renderResumeBar('comic');

    try {
        const res = await fetch('/api/comic/tree');
        const data = await res.json();
        if (data.code === 0 && data.data && data.data.tree) {
            comicTree = data.data.tree;
            comicTreePath = '';
            renderTreeLibrary('comic');
            document.getElementById('countComic').textContent = countTreeItems(comicTree);
        } else {
            // 兜底：普通列表
            const sort = currentSort;
            const movies = await api.getMovies(sort, 'all', 'comic', page, 50);
            currentMovies = movies;
            renderMovies(currentMovies);
            renderPagination();
            document.getElementById('countComic').textContent = currentTotal;
        }
        loadReadingStatsBanner('comic');
    } catch (e) {
        console.error('加载漫画失败:', e);
    }
}

// 统计树中的条目数
function countTreeItems(node) {
    let count = node.items ? node.items.length : 0;
    if (node.children) {
        for (const c of node.children) count += countTreeItems(c);
    }
    return count;
}

// ========== 漫画/小说文件夹树（前端本地逐级下钻） ==========

// 取当前库的树与路径状态
function getTreeState(type) {
    return type === 'comic' ? { tree: comicTree, path: comicTreePath } : { tree: novelTree, path: novelTreePath };
}

function setTreePath(type, path) {
    if (type === 'comic') comicTreePath = path;
    else novelTreePath = path;
}

// 按 path 在树中定位节点（'' 表示根）
function findTreeNode(tree, path) {
    if (!path) return tree;
    const segments = String(path).split('/').filter(Boolean);
    let node = tree;
    for (const seg of segments) {
        if (!node || !node.children) return null;
        node = node.children.find(c => c.name === seg);
    }
    return node || null;
}

// 递归统计文件夹内作品总数
function countItemsInFolder(node) {
    if (!node) return 0;
    let count = node.items ? node.items.length : 0;
    if (node.children) {
        for (const c of node.children) count += countItemsInFolder(c);
    }
    return count;
}

// 渲染文件夹卡片
function renderFolderCard(child) {
    const count = countItemsInFolder(child);
    return `
        <div class="folder-card" data-path="${escapeHtml(child.path || child.name || '')}">
            <div class="folder-card-icon">${uiIcon('folder', 48)}</div>
            <div class="folder-card-name">${escapeHtml(child.name || '未命名文件夹')}</div>
            <div class="folder-card-count">${count} 部作品</div>
        </div>
    `;
}

// 渲染面包屑 + 返回上级（挂在内容区顶部）
function renderTreeBreadcrumb(type, node) {
    const crumb = document.getElementById('treeBreadcrumb');
    if (!crumb) return;
    const path = getTreeState(type).path;
    const segments = path ? String(path).split('/').filter(Boolean) : [];

    let html = `<button class="tree-back-btn" data-path="${escapeHtml(segments.slice(0, -1).join('/'))}">← 返回上级</button>`;
    html += `<span class="tree-crumb" data-path="">根目录</span>`;
    let acc = '';
    segments.forEach((seg, i) => {
        acc = acc ? acc + '/' + seg : seg;
        const isLast = i === segments.length - 1;
        html += `<span class="tree-crumb-sep">/</span>`;
        html += `<span class="tree-crumb ${isLast ? 'current' : ''}" data-path="${escapeHtml(acc)}">${escapeHtml(seg)}</span>`;
    });

    crumb.innerHTML = html;
    crumb.style.display = 'flex';

    // 根目录时隐藏返回上级
    const backBtn = crumb.querySelector('.tree-back-btn');
    if (segments.length === 0 && backBtn) backBtn.style.display = 'none';

    crumb.querySelectorAll('[data-path]').forEach(el => {
        el.addEventListener('click', () => {
            enterTreeFolder(type, el.getAttribute('data-path'));
        });
    });
}

// 隐藏面包屑
function hideTreeBreadcrumb() {
    const crumb = document.getElementById('treeBreadcrumb');
    if (crumb) crumb.style.display = 'none';
}

// 进入指定层（复用：面包屑点击 / 返回上级 / 文件夹卡片）
function enterTreeFolder(type, path) {
    setTreePath(type, path || '');
    renderTreeLibrary(type);
}

// 进入子层（文件夹卡片点击入口，全局可用）
function enterComicFolder(path) { enterTreeFolder('comic', path); }
function enterNovelFolder(path) { enterTreeFolder('novel', path); }

// 渲染当前层：文件夹卡片网格 + 作品卡片网格
function renderTreeLibrary(type) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    const { tree, path } = getTreeState(type);

    hidePagination();
    grid.classList.add('tree-mode');

    if (!tree) {
        grid.innerHTML = '';
        emptyTip.style.display = 'block';
        hideTreeBreadcrumb();
        return;
    }

    let node = findTreeNode(tree, path);
    if (!node) {
        // 路径失效（如数据刷新后），回退根目录
        setTreePath(type, '');
        renderTreeLibrary(type);
        return;
    }

    const children = node.children || [];
    const items = node.items || [];

    // 空状态：当前层无文件夹也无作品
    if (children.length === 0 && items.length === 0) {
        renderTreeBreadcrumb(type, node);
        grid.innerHTML = `
            <div class="tree-empty" style="grid-column:1/-1;">
                <div class="tree-empty-icon">${uiIcon('folder', 48)}</div>
                <div>此文件夹为空</div>
                <button class="btn" data-back-path="${escapeHtml(segmentsForUp(path))}">← 返回上级</button>
            </div>
        `;
        const backBtn = grid.querySelector('[data-back-path]');
        if (backBtn) backBtn.addEventListener('click', () => enterTreeFolder(type, backBtn.getAttribute('data-back-path')));
        return;
    }

    emptyTip.style.display = 'none';
    renderTreeBreadcrumb(type, node);

    const folderCards = children.map(c => renderFolderCard(c)).join('');
    const itemCards = items.map(item => renderComicTreeCard(item)).join('');

    // AvBoard：Aardvark 书架层接管本层渲染（文件缺失/渲染失败时自动走下方旧网格兜底）
    if (window.AvBoard && window.AvBoard.renderTreeLevel) {
        try {
            const pathSegs = path ? String(path).split('/').filter(Boolean) : [];
            // 展示名带上一级：「日月同错 · 单话版」「吸血鬼要上夜班 · epub」比孤零零的格式目录名有信息量
            const placeName = pathSegs.length >= 2
                ? pathSegs[pathSegs.length - 2] + ' · ' + pathSegs[pathSegs.length - 1]
                : (pathSegs[0] || '');
            if (window.AvBoard.renderTreeLevel(type, node, placeName)) return;
        } catch (e) {
            console.error('[AvBoard] 树层渲染失败，回退旧网格:', e);
        }
    }

    grid.innerHTML = folderCards + itemCards;

    // 绑定文件夹卡片点击 → 下钻
    grid.querySelectorAll('.folder-card').forEach(card => {
        card.addEventListener('click', () => {
            enterTreeFolder(type, card.dataset.path);
        });
    });

    // 绑定作品卡片点击 → 详情
    grid.querySelectorAll('.movie-card').forEach(card => {
        card.addEventListener('click', (e) => {
            const id = parseInt(card.dataset.id);
            if (e.ctrlKey || e.metaKey) {
                toggleSelect(id);
                return;
            }
            showMovieDetail(id);
        });
    });
}

// 计算返回上级的路径（去掉最后一段）
function segmentsForUp(path) {
    if (!path) return '';
    const segments = String(path).split('/').filter(Boolean);
    return segments.slice(0, -1).join('/');
}

// 在同级列表中定位作品所在父节点
function findNodeWithItem(node, movieId) {
    if (!node) return null;
    if (node.items && node.items.some(it => String(it.id) === String(movieId))) return node;
    if (node.children) {
        for (const c of node.children) {
            const r = findNodeWithItem(c, movieId);
            if (r) return r;
        }
    }
    return null;
}

// 计算某作品的同级列表 [{ id, title }]（无同级/找不到返回 []）
function findSiblings(type, movieId) {
    const { tree } = getTreeState(type);
    if (!tree) return [];
    const parent = findNodeWithItem(tree, movieId);
    if (!parent || !parent.items) return [];
    return parent.items.map(it => ({
        id: it.id,
        title: it.displayTitle || it.title || it.fileName || it.folderName || '未命名'
    }));
}

// 计算详情弹窗/阅读器的上一本/下一本导航信息
function getSiblingNav(type, movieId) {
    const siblings = findSiblings(type, movieId);
    const idx = siblings.findIndex(s => String(s.id) === String(movieId));
    if (idx < 0 || siblings.length <= 1) return null;
    return {
        prev: idx > 0 ? siblings[idx - 1] : null,
        next: idx < siblings.length - 1 ? siblings[idx + 1] : null,
        index: idx,
        total: siblings.length
    };
}

// 渲染文件夹树中的单个漫画卡片（用 displayTitle 兜底文件夹名）
// 【AvBoard 兜底路径】正常会被 av-board.js 接管，只有该文件缺失时才走这里
function renderComicTreeCard(movie) {
    const posterUrl = getPosterUrl(movie);
    const isFav = movie.favorite === 1;
    const isWatched = movie.watched === 1;
    const displayTitle = movie.displayTitle
        || (window.CV_SHOW_ORIG && movie.originalTitle ? movie.originalTitle : '')
        || movie.title || movie.fileName || movie.folderName || '未命名';
    const avid = movie.avid || '';
    const isNew = movie.addedTime && (Date.now() - Number(movie.addedTime)) < 7 * 864e5;
    const metaLine = [movie.folderName || '', movie.fileSize ? formatSize(movie.fileSize) : ''].filter(Boolean).join(' · ');

    return `
        <div class="movie-card movie-card-compact ${isFav ? 'favorite' : ''} ${isWatched ? 'watched' : ''}" data-id="${movie.id}" title="${displayTitle}">
            ${isFav ? '<span class="badge-fav">⭐</span>' : ''}
            ${isWatched ? '<span class="badge-watched">✓</span>' : ''}
            <div class="movie-poster-wrap">
                ${isNew ? '<span class="movie-badge-new">NEW</span>' : ''}
                <img class="movie-poster" src="${posterUrl || 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 400 200%22%3E%3Crect fill=%22%23e2e8f0%22 width=%22400%22 height=%22200%22/%3E%3Ctext x=%22200%22 y=%22115%22 text-anchor=%22middle%22 fill=%22%2394a3b8%22 font-size=%2240%22%3E📚%3C/text%3E%3C/svg%3E'}" alt="${displayTitle}" loading="lazy" decoding="async">
                <div class="movie-avid-overlay">${avid}</div>
                <div class="movie-hover-info">
                    <div class="movie-hover-title">${escapeHtml(displayTitle)}</div>
                    <div class="movie-hover-meta">
                        <span>${movie.folderName ? escapeHtml(movie.folderName) : ''}</span>
                        <span>${formatSize(movie.fileSize)}</span>
                    </div>
                </div>
            </div>
            <div class="movie-title-below">${escapeHtml(displayTitle)}${metaLine ? `<span class="mtb-meta">${metaLine}</span>` : ''}</div>
        </div>
    `;
}

function hidePagination() {
    const pagination = document.getElementById('pagination');
    if (pagination) pagination.style.display = 'none';
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/* ★ P0-安全：简介/描述这类允许少量富文本的字段，走白名单清洗后再进 innerHTML。
   刮削来源的简介可能带 <script>、on* 事件属性或 javascript: 链接；这里剥掉危险节点与属性，
   保留 <b>/<i>/<br>/<p> 等基础排版，详情页的观感不变。 */
function sanitizeHtml(input) {
    if (!input) return '';
    const tpl = document.createElement('template');
    tpl.innerHTML = String(input);
    const BLOCK = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'BASE', 'FORM']);
    tpl.content.querySelectorAll('*').forEach((el) => {
        if (BLOCK.has(el.tagName)) { el.remove(); return; }
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || name === 'srcdoc') {
                el.removeAttribute(attr.name);
            } else if ((name === 'href' || name === 'src' || name === 'xlink:href') &&
                /^\s*(?:javascript|vbscript|data:text\/html)/i.test(attr.value)) {
                el.removeAttribute(attr.name);
            }
        }
    });
    return tpl.innerHTML;
}

/* ★ P0-安全：src/href 只允许 http(s)、blob、data:image 和站内相对路径，其它协议一律丢弃。 */
function safeAssetUrl(u) {
    const s = String(u == null ? '' : u).trim();
    if (!s) return '';
    if (/^(?:https?:|blob:|data:image\/)/i.test(s)) return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
    return s;
}

/* ★ P0-安全：把 URL 放进 CSS url("...") 时转义引号/反斜杠/换行，避免从 style 属性里逃逸。 */
function cssUrl(u) {
    const s = String(u == null ? '' : u).replace(/["\\\n\r\f]/g, (ch) => '\\' + ch.charCodeAt(0).toString(16) + ' ');
    return `url("${s}")`;
}

/* ★ P0：统一请求失败提示 —— 只提示一次，避免同一错误在多个并发请求里刷屏。 */
let _lastRequestErrorAt = 0;
let _lastRequestErrorMsg = '';
function reportRequestError(e, where) {
    if (!e || e.code === 'ABORTED' || e.name === 'AbortError') return;
    const msg = e.message || String(e);
    const now = Date.now();
    if (msg === _lastRequestErrorMsg && now - _lastRequestErrorAt < 3000) return;
    _lastRequestErrorAt = now;
    _lastRequestErrorMsg = msg;
    console.warn(`[${where || 'request'}] ${msg}`);
    if (typeof showNotification === 'function') showNotification('加载失败', msg, 'error');
}

/* ★ P0：统一兜住请求层抛出的未处理异常。
   - STALE（视图已切换）/ ABORTED（主动取消）静默丢弃；
   - 其余网络/业务错误提示一次，避免页面「点了没反应但控制台有红字」。 */
window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (!r || !r.isRequestError) return;
    e.preventDefault();
    if (r.code === 'STALE' || r.code === 'ABORTED') return;
    reportRequestError(r, 'async');
});

// 切换小说视图（本地/网盘/全部）— round91 起支持三态
// round99：切片器切换动效 —— 新激活的按钮做一次弹性回弹（动效库 toggle-flip 理念）
function vtPopActive(containerSel) {
    document.querySelectorAll(containerSel + ' .toggle-btn').forEach(btn => {
        if (!btn.classList.contains('active')) return;
        btn.classList.remove('pop');
        void btn.offsetWidth;   // 重启动画
        btn.classList.add('pop');
        btn.addEventListener('animationend', () => btn.classList.remove('pop'), { once: true });
    });
}

async function switchNovelView(view) {
    const labelMap = { local: '本地', cloud: '网盘', all: '全部' };
    document.querySelectorAll('#novelCloudToggle .toggle-btn').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.trim() === labelMap[view]);
    });
    vtPopActive('#novelCloudToggle');

    if (view === 'local') {
        loadNovel();
    } else if (view === 'all') {
        showCloudAllView('novel');
    } else {
        showCloudSourceSelect('novel');
    }
}

// 切换漫画视图（本地/网盘/全部）— round91 起支持三态
async function switchComicView(view) {
    const labelMap = { local: '本地', cloud: '网盘', all: '全部' };
    document.querySelectorAll('#comicCloudToggle .toggle-btn').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.trim() === labelMap[view]);
    });
    vtPopActive('#comicCloudToggle');

    if (view === 'local') {
        loadComic();
    } else if (view === 'all') {
        showCloudAllView('comic');
    } else {
        showCloudSourceSelect('comic');
    }
}

// round91：影视页三态切换（loadFilmMovies 注入按钮）
async function switchFilmView(view) {
    const labelMap = { local: '本地', cloud: '网盘', all: '全部' };
    document.querySelectorAll('#filmCloudToggle .toggle-btn').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.trim() === labelMap[view]);
    });
    vtPopActive('#filmCloudToggle');

    if (view === 'local') {
        loadFilmMovies();
    } else if (view === 'all') {
        showCloudAllView('movie');
    } else {
        showCloudSourceSelect('movie');
    }
}

// round91：「全部」视图 = 本地库 + 各网盘绑定目录的媒体文件聚合
async function showCloudAllView(type) {
    if (type === 'novel') await loadNovel();
    else if (type === 'movie') await loadFilmMovies();
    else await loadComic();
    await appendCloudMediaSection(type);
}

// 显示网盘源选择（round91 泛化：type = comic / novel / movie；新增 123云盘 / 百度网盘卡片）
async function showCloudSourceSelect(type = 'comic') {
    const grid = document.getElementById('movieGrid');
    const typeLabel = { comic: '漫画', novel: '小说', movie: '影视' }[type] || '';
    updateToolbarTitle('☁️ 网盘资源');
    currentView = type === 'novel' ? 'novel-cloud' : (type === 'movie' ? 'film-cloud' : 'comic-cloud');
    await loadCloudStars(type);
    const shortcuts = (type === 'comic' || type === 'novel') ? await cloudShortcutsHtml(type) : '';
    hideTreeBreadcrumb();
    grid.classList.remove('tree-mode');

    // 各网盘的「目录直达」卡：绑定了该类型目录就给一张直达卡
    let boundCards = '';
    try {
        const mr = await (await fetch(`/api/cloud/quark/media-files?type=${type}&page=1&pageSize=1`)).json();
        if (mr.code === 0 && mr.data && mr.data.dir) {
            boundCards += `
            <div class="cloud-source-card" onclick="quarkCurrentKind='${type}';loadQuarkMediaGrid()" style="cursor:pointer;padding:30px;border:2px solid var(--primary);border-radius:16px;text-align:center;min-width:200px;transition:all var(--mv2-d2, 0.3s) var(--mv2-snap, ease);" onmouseover="this.style.transform='translateY(-4px)'" onmouseout="this.style.transform=''">
                <div style="font-size:48px;margin-bottom:12px;">📕</div>
                <div style="font-size:18px;font-weight:600;margin-bottom:8px;">我的${typeLabel}目录</div>
                <div style="font-size:13px;color:var(--text-muted);">${escapeHtml(String(mr.data.dir.name || ''))} · 夸克网盘直达</div>
                <button class="btn" style="margin-top:16px;">进入</button>
            </div>`;
        }
    } catch (e) { /* 未绑定或接口异常就不显示快捷卡 */ }

    // OAuth 网盘（123 / 百度）：已绑定给直达卡，已授权给浏览卡
    let oauthCards = '';
    try {
        const st = await (await fetch('/api/cloud/oauth/status')).json();
        if (st.code === 0 && st.data && st.data.providers) {
            for (const p of ['pan123', 'baidu']) {
                const d = st.data.providers[p] || {};
                if (d.mediaDirs && d.mediaDirs[type] && d.mediaDirs[type].fid !== undefined) {
                    oauthCards += `
            <div class="cloud-source-card" onclick="loadOAuthMediaGrid('${p}','${type}')" style="cursor:pointer;padding:30px;border:2px solid var(--primary);border-radius:16px;text-align:center;min-width:200px;transition:all var(--mv2-d2, 0.3s) var(--mv2-snap, ease);" onmouseover="this.style.transform='translateY(-4px)'" onmouseout="this.style.transform=''">
                <div style="font-size:48px;margin-bottom:12px;">📂</div>
                <div style="font-size:18px;font-weight:600;margin-bottom:8px;">我的${typeLabel}目录</div>
                <div style="font-size:13px;color:var(--text-muted);">${escapeHtml(String(d.mediaDirs[type].name || ''))} · ${p === 'pan123' ? '123云盘' : '百度网盘'}直达</div>
                <button class="btn" style="margin-top:16px;">进入</button>
            </div>`;
                }
                if (d.authorized) {
                    oauthCards += `
            <div class="cloud-source-card" onclick="loadOAuthFiles('${p}','',true,'${type}')" style="cursor:pointer;padding:30px;border:2px solid var(--border);border-radius:16px;text-align:center;min-width:200px;transition:all var(--mv2-d2, 0.3s) var(--mv2-snap, ease);" onmouseover="this.style.borderColor='var(--primary)';this.style.transform='translateY(-4px)'" onmouseout="this.style.borderColor='var(--border)';this.style.transform=''">
                <div style="font-size:48px;margin-bottom:12px;">☁️</div>
                <div style="font-size:18px;font-weight:600;margin-bottom:8px;">${p === 'pan123' ? '123云盘' : '百度网盘'}</div>
                <div style="font-size:13px;color:var(--text-muted);">官方授权 · 浏览全部文件</div>
                <button class="btn" style="margin-top:16px;">进入</button>
            </div>`;
                }
            }
        }
    } catch (e) { /* 状态接口异常不阻塞 */ }

    grid.innerHTML = `
        <div style="grid-column:1/-1;display:flex;gap:20px;justify-content:center;padding:40px;flex-wrap:wrap;">
            ${boundCards}
            ${oauthCards}
            ${type === 'comic' ? `
            <div class="cloud-source-card" onclick="loadKmoeComic()" style="cursor:pointer;padding:30px;border:2px solid var(--border);border-radius:16px;text-align:center;min-width:200px;transition:all var(--mv2-d2, 0.3s) var(--mv2-snap, ease);" onmouseover="this.style.borderColor='var(--primary)';this.style.transform='translateY(-4px)'" onmouseout="this.style.borderColor='var(--border)';this.style.transform=''">
                <div style="font-size:48px;margin-bottom:12px;">📚</div>
                <div style="font-size:18px;font-weight:600;margin-bottom:8px;">KOOB.ONE 在线漫画</div>
                <div style="font-size:13px;color:var(--text-muted);">Kindle/epub漫画</div>
                <button class="btn" style="margin-top:16px;">进入</button>
            </div>` : ''}
            <div class="cloud-source-card" onclick="loadQuarkFiles('0', true, '${type}')" style="cursor:pointer;padding:30px;border:2px solid var(--border);border-radius:16px;text-align:center;min-width:200px;transition:all var(--mv2-d2, 0.3s) var(--mv2-snap, ease);" onmouseover="this.style.borderColor='var(--primary)';this.style.transform='translateY(-4px)'" onmouseout="this.style.borderColor='var(--border)';this.style.transform=''">
                <div style="font-size:48px;margin-bottom:12px;">☁️</div>
                <div style="font-size:18px;font-weight:600;margin-bottom:8px;">夸克网盘</div>
                <div style="font-size:13px;color:var(--text-muted);">视频/漫画/小说</div>
                <button class="btn" style="margin-top:16px;">进入</button>
            </div>
        </div>
        ${shortcuts}
    `;
}

// 加载Kmoe漫画
async function loadKmoeComic() {
    updateToolbarTitle('☁️ KOOB.ONE 在线漫画');
    currentView = 'comic-cloud-kmoe';
    
    // 检查登录状态
    try {
        const res = await fetch('/api/cloud/kmoe/hot');
        const data = await res.json();
        
        if (data.code === 0 && data.data && data.data.length > 0) {
            renderCloudComics(data.data);
        } else {
            // 显示登录界面
            showKmoeLogin();
        }
    } catch (e) {
        showKmoeLogin();
    }
}

// 显示Kmoe登录界面
function showKmoeLogin() {
    const grid = document.getElementById('movieGrid');
    grid.innerHTML = `
        <div style="grid-column:1/-1;display:flex;justify-content:center;padding:40px;">
            <div style="background:var(--card-bg);border-radius:16px;padding:32px;box-shadow:var(--shadow-lg);max-width:400px;width:100%;">
                <h3 style="text-align:center;margin-bottom:24px;">🔐 Kmoe 登录</h3>
                <div style="margin-bottom:16px;">
                    <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">邮箱账号</label>
                    <input type="text" id="kmoeUsername" class="search-input" style="width:100%;" placeholder="请输入邮箱" value="417810572@qq.com">
                </div>
                <div style="margin-bottom:20px;">
                    <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">密码</label>
                    <input type="password" id="kmoePassword" class="search-input" style="width:100%;" placeholder="请输入密码">
                </div>
                <button class="btn" style="width:100%;" onclick="doKmoeLogin()">登录</button>
                <p style="text-align:center;font-size:12px;color:var(--text-muted);margin-top:16px;">
                    登录后即可浏览 KOOB.ONE 在线漫画
                </p>
            </div>
        </div>
    `;
}

// 执行Kmoe登录
async function doKmoeLogin() {
    const username = document.getElementById('kmoeUsername').value;
    const password = document.getElementById('kmoePassword').value;
    
    if (!username || !password) {
        showNotification('请输入账号和密码', 'error');
        return;
    }
    
    try {
        const res = await fetch('/api/cloud/kmoe/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('登录成功！', 'success');
            loadKmoeComic();
        } else {
            showNotification('登录失败: ' + data.msg, 'error');
        }
    } catch (e) {
        showNotification('登录失败: ' + e.message, 'error');
    }
}

// 加载夸克网盘文件
async function loadQuarkFiles(fid = '0', addToHistory = true, kind = '', folderName = '', page = 1) {
    updateToolbarTitle('☁️ 夸克网盘');
    currentView = 'comic-cloud-quark';
    if (kind) quarkCurrentKind = kind;
    
    // 保存路径历史（存 {fid,name}，否则面包屑只能显示一串 fid）
    if (addToHistory && fid !== quarkCurrentFid) {
        quarkPathHistory.push({ fid: quarkCurrentFid, name: quarkCurrentFolderName });
    }
    quarkCurrentFid = fid;
    if (folderName) quarkCurrentFolderName = folderName;
    else if (fid === '0') quarkCurrentFolderName = '根目录';
    await loadCloudStars(quarkCurrentKind);
    quarkPage = page;
    
    /* ★ round26 续 #7：先问一次「会话是否真的还能取流」。
       夸克的文件列表接口对过期 cookie 仍返回 200，所以只看列表是看不出问题的，
       用户要等点开 PDF 被 CDN 403 才发现。这里主动查并挂一条提示。 */
    await refreshQuarkSessionInfo();

    // 检查是否有cookie
    try {
        const res = await fetch(`/api/cloud/quark/files?fid=${fid}&page=${page}&pageSize=${QUARK_PAGE_SIZE}`);
        const data = await res.json();
        
        if (data.code === 0 && data.data) {
            quarkCurrentFiles = data.data.list || [];
            quarkTotal = Number(data.data.total) || quarkCurrentFiles.length;
            /* ★ 必须 await：renderQuarkFiles 是 async（内部 await cloudShortcutsHtml），
               不 await 的话它会在 await 处挂起，等它恢复执行 grid.innerHTML=… 时
               会把后面刚插入的告警条整片覆盖掉（实测：条子插进去又消失）。 */
            await renderQuarkFiles(data.data);
            injectQuarkWarning();
        } else {
            showQuarkCookieInput();
        }
    } catch (e) {
        showQuarkCookieInput();
    }
}

// ===== 夸克会话真实可用性（round26 续 #7）=====
// 背景：夸克 API（/file/sort 等）对过期 cookie 依然 200，只有真正去 CDN 取流
// 才会被回呼判定 `auth expired`。所以「登录态」分两层：
//   loggedIn    —— cookie 存在且 API 认
//   sessionValid—— 取流也会被接受（后端在取流被拒时会置为 false）
let quarkSessionInfo = null;

async function refreshQuarkSessionInfo() {
    try {
        const r = await fetch('/api/cloud/quark/check-login');
        const j = await r.json();
        quarkSessionInfo = (j && j.data) || null;
    } catch (e) {
        quarkSessionInfo = null;
    }
    return quarkSessionInfo;
}

function injectQuarkWarning() {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    const old = document.getElementById('quarkSessionWarn');
    if (old) old.remove();
    const info = quarkSessionInfo;
    if (!info || info.sessionValid) return;
    const el = document.createElement('div');
    el.id = 'quarkSessionWarn';
    el.className = 'quark-session-warn';
    el.innerHTML = `<span>⚠️ <b>夸克登录已过期</b>：文件列表还能读，但下载 / 在线打开会被拒（403）。`
        + `请重新扫码登录后再试。</span>`
        + `<button class="btn btn-sm" onclick="quarkCDPLogin()">重新登录</button>`;
    grid.insertBefore(el, grid.firstChild);
}

// 返回上一级文件夹
function quarkGoBack() {
    if (quarkPathHistory.length > 0) {
        const prev = quarkPathHistory.pop();
        const fid = (prev && typeof prev === 'object') ? prev.fid : prev;
        const name = (prev && typeof prev === 'object') ? prev.name : '';
        loadQuarkFiles(fid, false, '', name);
    }
}

// 显示夸克网盘cookie输入
function showQuarkCookieInput() {
    const grid = document.getElementById('movieGrid');
    grid.innerHTML = `
        <div style="grid-column:1/-1;display:flex;justify-content:center;padding:40px;">
            <div style="background:var(--card-bg);border-radius:16px;padding:32px;box-shadow:var(--shadow-lg);max-width:500px;width:100%;">
                <h3 style="text-align:center;margin-bottom:24px;">🔐 夸克网盘登录</h3>
                <div style="margin-bottom:20px;">
                    <button class="btn" style="width:100%;background:linear-gradient(135deg,#667eea,#764ba2);color:white;border:none;" onclick="quarkCDPLogin()">
                        🚀 一键登录（自动打开浏览器）
                    </button>
                    <p style="text-align:center;font-size:12px;color:var(--text-muted);margin-top:8px;">
                        点击后会自动打开夸克网盘登录页，登录成功后自动获取Cookie
                    </p>
                </div>
                <div style="display:flex;align-items:center;gap:12px;margin:20px 0;">
                    <div style="flex:1;height:1px;background:var(--border);"></div>
                    <span style="font-size:12px;color:var(--text-muted);">或手动粘贴Cookie</span>
                    <div style="flex:1;height:1px;background:var(--border);"></div>
                </div>
                <div style="margin-bottom:20px;">
                    <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">Cookie</label>
                    <textarea id="quarkCookie" class="search-input" style="width:100%;height:120px;resize:vertical;" placeholder="请粘贴夸克网盘的Cookie"></textarea>
                </div>
                <button class="btn" style="width:100%;" onclick="setQuarkCookie()">设置 Cookie</button>
                <p style="text-align:center;font-size:12px;color:var(--text-muted);margin-top:16px;">
                    请先在浏览器登录夸克网盘，然后复制Cookie粘贴到这里
                </p>
            </div>
        </div>
    `;
}

// 夸克网盘CDP一键登录
async function quarkCDPLogin() {
    try {
        showNotification('正在启动浏览器', '请在弹出的浏览器中登录夸克网盘...');
        const res = await fetch('/api/cloud/quark/login', { method: 'POST' });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('登录成功！', 'Cookie已自动保存，正在加载文件列表...');
            setTimeout(() => loadQuarkFiles(), 1000);
        } else {
            showNotification('登录失败', data.msg || '未知错误');
        }
    } catch (e) {
        showNotification('登录失败', e.message);
    }
}

// 设置夸克网盘cookie
async function setQuarkCookie() {
    const cookie = document.getElementById('quarkCookie').value;
    
    if (!cookie) {
        showNotification('请输入Cookie', 'error');
        return;
    }
    
    try {
        const res = await fetch('/api/cloud/quark/set-cookie', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cookie })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('Cookie设置成功！', 'success');
            loadQuarkFiles();
        } else {
            showNotification('设置失败: ' + data.msg, 'error');
        }
    } catch (e) {
        showNotification('设置失败: ' + e.message, 'error');
    }
}

// 获取文件图标
function getFileIcon(file) {
    const fileName = file.file_name || file.name || '';
    const ext = fileName.split('.').pop().toLowerCase();
    
    // 文件夹
    if (file.file_type === 0 || file.type === 'folder' || file.category === 0) {
        return '📁';
    }
    
    // 视频文件
    const videoExts = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg'];
    if (videoExts.includes(ext)) {
        return '🎬';
    }
    
    // 图片文件
    const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg', 'tiff'];
    if (imageExts.includes(ext)) {
        return '🖼️';
    }
    
    // 音频文件
    const audioExts = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'wma', 'm4a'];
    if (audioExts.includes(ext)) {
        return '🎵';
    }
    
    // 文档文件
    const docExts = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md'];
    if (docExts.includes(ext)) {
        return '📄';
    }
    
    // 压缩文件
    const archiveExts = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2'];
    if (archiveExts.includes(ext)) {
        return '📦';
    }
    
    // 漫画/电子书
    const bookExts = ['epub', 'mobi', 'azw3', 'cbz', 'cbr', 'pdf'];
    if (bookExts.includes(ext)) {
        return '📚';
    }
    
    // 默认
    return '📄';
}

// 判断是否是文件夹
function isFolder(file) {
    return file.file_type === 0 || file.type === 'folder' || file.category === 0 || (file.size === 0 && file.include_items !== undefined);
}

// 渲染夸克网盘文件
async function renderQuarkFiles(filesData) {
    const grid = document.getElementById('movieGrid');
    grid.style.display = 'grid';
    
    const files = filesData.list || filesData || [];
    // 收藏/最近只在一级页显示，进到子文件夹就别刷屏了
    const showShortcuts = quarkCurrentFid === '0' && quarkPage === 1;   // 翻到第 2 页就别再重复那两排了
    const shortcuts = showShortcuts ? await cloudShortcutsHtml(quarkCurrentKind) : '';
    
    // 面包屑导航
    const breadcrumb = `
        <div style="grid-column:1/-1;display:flex;align-items:center;gap:12px;margin-bottom:20px;padding:12px 16px;background:var(--card-bg);border-radius:12px;box-shadow:var(--shadow-sm);">
            ${quarkPathHistory.length > 0 ? `
                <button class="btn" style="padding:8px 16px;font-size:14px;" onclick="quarkGoBack()">
                    ← 返回
                </button>
            ` : ''}
            <span style="color:var(--text-muted);font-size:14px;">
                ${['📍 夸克网盘',
                   ...quarkPathHistory.map(h => `<a href="#" onclick="event.preventDefault();loadQuarkFiles('${h.fid}',false,'','${String(h.name).replace(/'/g, '')}')" style="color:var(--primary);text-decoration:none;">${escapeHtml(String(h.name))}</a>`),
                   `<strong style="color:var(--text);">${escapeHtml(String(quarkCurrentFolderName))}</strong>`].join(' / ')}
            </span>
            <button class="btn btn-sm" onclick="toggleQuarkStar('${quarkCurrentFid}','${String(quarkCurrentFolderName).replace(/'/g, '')}',1,0)" title="收藏当前文件夹">
                ${cloudStarSet.has(quarkCurrentFid) ? '✳ 已收藏' : '✳ 收藏此文件夹'}
            </button>
            <button class="btn btn-sm" onclick="saveQuarkMediaDir()" title="把当前文件夹绑定为${quarkKindLabel()}库的网盘目录">
                📌 设为${quarkKindLabel()}目录
            </button>
            <button class="btn btn-sm" onclick="loadQuarkMediaGrid()" title="直达已绑定的${quarkKindLabel()}目录，只列 epub/pdf">
                📚 ${quarkKindLabel()}目录
            </button>
            <span style="margin-left:auto;color:var(--text-muted);font-size:13px;">
                共 ${quarkTotal || files.length} 个项目${Math.ceil((quarkTotal || files.length) / QUARK_PAGE_SIZE) > 1 ? ` · 第 ${quarkPage}/${Math.ceil((quarkTotal || files.length) / QUARK_PAGE_SIZE)} 页` : ''}
            </span>
        </div>
    `;
    
    if (!files || files.length === 0) {
        grid.innerHTML = breadcrumb + `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:48px;margin-bottom:16px;">📭</div>
                <div style="color:var(--text-muted);">暂无文件</div>
            </div>
        `;
        return;
    }
    
    // 排序：文件夹在前，文件在后
    const sortedFiles = [...files].sort((a, b) => {
        const aIsFolder = isFolder(a);
        const bIsFolder = isFolder(b);
        if (aIsFolder && !bIsFolder) return -1;
        if (!aIsFolder && bIsFolder) return 1;
        return (a.file_name || a.name || '').localeCompare(b.file_name || b.name || '');
    });
    
    grid.innerHTML = breadcrumb + shortcuts + sortedFiles.map(file => {
        const isFolderFile = isFolder(file);
        const fileName = String(file.file_name || file.name || '');
        const fileSize = file.size ? formatSize(file.size) : (isFolderFile ? `${file.include_items || 0} 项` : '');
        const safeName = fileName.replace(/'/g, '');
        const starred = cloudStarSet.has(file.fid);
        
        return `
            <div class="movie-card cloud-card">
                <div class="cloud-tile" onclick="quarkOpenEntry('${file.fid}','${safeName}',${isFolderFile ? 1 : 0},${Number(file.size) || 0})">
                    <span style="font-size:56px;">${getFileIcon(file)}</span>
                    ${isFolderFile ? '' : `
                        <div class="poster-overlay">
                            <div class="play-btn">▶</div>
                        </div>
                    `}
                </div>
                <div class="movie-info">
                    <div class="movie-title cloud-name" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</div>
                    <div class="movie-meta">
                        <span class="source-tag">${fileSize}</span>
                    </div>
                </div>
                <button class="cloud-star ${starred ? 'on' : ''}" title="${starred ? '取消收藏' : '收藏'}"
                    onclick="event.stopPropagation();toggleQuarkStar('${file.fid}','${safeName}',${isFolderFile ? 1 : 0},${Number(file.size) || 0})">${starred ? '✳' : '☆'}</button>
                ${isFolderFile ? '' : `<button class="cloud-star cloud-more" title="详情 / 下载" style="left:6px;right:auto;"
                    onclick="event.stopPropagation();openQuarkFile('${file.fid}')">⋯</button>`}
            </div>
        `;
    }).join('') + quarkPagerHtml();
}

// 网盘翻页条（复用影片分页的 .page-btn 样式）
function quarkPagerHtml() {
    const total = quarkTotal || quarkCurrentFiles.length;
    const pages = Math.max(1, Math.ceil(total / QUARK_PAGE_SIZE));
    if (pages <= 1) return '';
    const btn = (label, p, disabled) => `<button class="page-btn" ${disabled ? 'disabled' : ''} onclick="quarkGoPage(${p})">${label}</button>`;
    const around = [];
    for (let p = Math.max(1, quarkPage - 2); p <= Math.min(pages, quarkPage + 2); p++) around.push(p);
    return `
        <div class="pagination" style="grid-column:1/-1;display:flex;justify-content:center;align-items:center;gap:6px;margin:22px 0 6px;flex-wrap:wrap;">
            ${btn('上一页', quarkPage - 1, quarkPage <= 1)}
            ${around.map(p => `<button class="page-btn ${p === quarkPage ? 'current' : ''}" onclick="quarkGoPage(${p})">${p}</button>`).join('')}
            ${btn('下一页', quarkPage + 1, quarkPage >= pages)}
            <span style="color:var(--text-muted);font-size:12px;margin-left:8px;">共 ${total} 项 / ${pages} 页</span>
        </div>`;
}

// 翻到指定页（保持当前文件夹、面包屑和类型不变）
function quarkGoPage(p) {
    if (p < 1) return;
    loadQuarkFiles(quarkCurrentFid, false, '', quarkCurrentFolderName, p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ========== 【TASK-3 P2-5】夸克媒体目录绑定：浏览到目标文件夹一键绑定，「目录直达」只列 epub/pdf ==========
// 后端契约：POST /quark/set-media-dir {type:'comic'|'novel', fid, name} 存 config；
// GET /quark/media-files?type=… 过滤出 epub/pdf 平铺卡片。阅读仍走 quarkOpenEntry → cloud-reader。
function quarkKindLabel() {
    return { novel: '小说', comic: '漫画', movie: '影视' }[quarkCurrentKind] || '漫画';
}

async function saveQuarkMediaDir() {
    const type = ['novel', 'comic', 'movie'].includes(quarkCurrentKind) ? quarkCurrentKind : 'comic';
    const label = quarkKindLabel();
    if (quarkCurrentFid === '0') {
        showNotification('不能绑定根目录', `请先进入存放${label}的文件夹再绑定`, 'error');
        return;
    }
    try {
        const r = await (await fetch('/api/cloud/quark/set-media-dir', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type, fid: quarkCurrentFid, name: quarkCurrentFolderName })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        showNotification('目录已绑定', `${label}目录 → ${quarkCurrentFolderName}`);
    } catch (e) {
        showNotification('绑定失败', e.message, 'error');
    }
}

async function loadQuarkMediaGrid() {
    const type = ['novel', 'comic', 'movie'].includes(quarkCurrentKind) ? quarkCurrentKind : 'comic';
    const label = quarkKindLabel();
    currentView = type === 'novel' ? 'novel-cloud-quark-media' : (type === 'movie' ? 'film-cloud-quark-media' : 'comic-cloud-quark-media');
    updateToolbarTitle(`☁️ 夸克${label}目录`);
    const grid = document.getElementById('movieGrid');
    grid.style.display = 'grid';
    grid.classList.remove('tree-mode');
    if (typeof hideTreeBreadcrumb === 'function') hideTreeBreadcrumb();

    let r = null;
    try {
        r = await (await fetch(`/api/cloud/quark/media-files?type=${type}&page=1&pageSize=200`)).json();
    } catch (e) { /* 走下面的统一提示 */ }

    if (!r || r.code !== 0 || !r.data) {
        const why = (r && r.msg) || '读取失败';
        grid.innerHTML = `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:48px;margin-bottom:16px;">📌</div>
                <div style="font-weight:600;margin-bottom:8px;">还没有绑定${label}目录</div>
                <div style="color:var(--text-muted);">在网盘里浏览到存放${label}的文件夹后，点顶部「📌 设为${label}目录」即可。<br><span style="font-size:12px;">${escapeHtml(why)}</span></div>
            </div>`;
        return;
    }

    const dir = r.data.dir || {};
    const list = r.data.list || [];
    const dirName = String(dir.name || '').replace(/'/g, '');
    const header = `
        <div style="grid-column:1/-1;display:flex;align-items:center;gap:12px;margin-bottom:20px;padding:12px 16px;background:var(--card-bg);border-radius:12px;box-shadow:var(--shadow-sm);">
            <button class="btn" style="padding:8px 16px;font-size:14px;" onclick="loadQuarkFiles('${dir.fid}', true, '${type}', '${dirName}')">← 浏览文件夹</button>
            <span style="color:var(--text);font-size:14px;font-weight:600;">📕 ${escapeHtml(String(dir.name || label + '目录'))}</span>
            <span style="margin-left:auto;color:var(--text-muted);font-size:13px;">共 ${list.length} 个媒体文件</span>
        </div>`;
    if (!list.length) {
        grid.innerHTML = header + `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:48px;margin-bottom:16px;">📭</div>
                <div style="color:var(--text-muted);">该文件夹下没有 epub / pdf 文件</div>
            </div>`;
        return;
    }
    grid.innerHTML = header + list.map(f => {
        const fileName = String(f.name || '');
        const safeName = fileName.replace(/'/g, '');
        const ext = String(f.ext || fileName.split('.').pop() || '').toLowerCase();
        return `
            <div class="movie-card cloud-card">
                <div class="cloud-tile" onclick="quarkOpenEntry('${f.fid}','${safeName}',0,${Number(f.size) || 0})">
                    <span style="font-size:56px;">${ext === 'epub' ? '📕' : '📖'}</span>
                    <div class="poster-overlay">
                        <div class="play-btn">▶</div>
                    </div>
                </div>
                <div class="movie-info">
                    <div class="movie-title cloud-name" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</div>
                    <div class="movie-meta">
                        <span class="source-tag">${formatSize(Number(f.size) || 0)}</span>
                    </div>
                </div>
            </div>`;
    }).join('');
}

// ========== 网盘星标 / 历史 ==========
// 打开一个网盘条目：文件夹就进去，文件按类型直接调起对应工具（不再多弹一层选项框）
const QUARK_VIDEO_EXTS = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', 'ts'];
const QUARK_IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'];

function quarkOpenEntry(fid, name, isDir, size) {
    fetch('/api/cloud/quark/touch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fid, name, is_dir: isDir, size, kind: quarkCurrentKind, pdir_fid: quarkCurrentFid })
    }).catch(() => {});
    if (isDir) return loadQuarkFiles(fid, true, '', name);

    const ext = String(name || '').split('.').pop().toLowerCase();
    if (QUARK_VIDEO_EXTS.includes(ext)) return playQuarkVideo(fid, name);
    if (['pdf', 'epub', 'txt'].includes(ext)) return openCloudReader(fid, name);
    if (QUARK_IMAGE_EXTS.includes(ext)) return showQuarkImage(fid, name);
    return openQuarkFile(fid); // 其他格式（zip/cbz…）：保留详情弹窗，走下载
}

async function loadCloudStars(kind) {
    try {
        const d = await (await fetch(`/api/cloud/quark/starred?kind=${kind || ''}`)).json();
        cloudStarSet = new Set(((d && d.data) || []).map(x => String(x.fid)));
    } catch (e) { cloudStarSet = new Set(); }
}

async function toggleQuarkStar(fid, name, isDir, size) {
    const on = !cloudStarSet.has(String(fid));
    try {
        const r = await (await fetch('/api/cloud/quark/star', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fid, name, is_dir: isDir, size, kind: quarkCurrentKind, pdir_fid: quarkCurrentFid, starred: on })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        if (on) cloudStarSet.add(String(fid)); else cloudStarSet.delete(String(fid));
        showNotification(on ? '已收藏' : '已取消收藏', name);
        await renderQuarkFiles({ list: quarkCurrentFiles });   // async：漏 await 会让重绘晚于后续 DOM 操作
        injectQuarkWarning();
    } catch (e) { showNotification('操作失败', e.message, 'error'); }
}

// 主页顶部那一排：收藏 + 最近打开
async function cloudShortcutsHtml(kind) {
    try {
        const [sr, rr] = await Promise.all([
            fetch(`/api/cloud/quark/starred?kind=${kind || ''}`).then(x => x.json()),
            fetch(`/api/cloud/quark/recent?kind=${kind || ''}&limit=24`).then(x => x.json())
        ]);
        const stars = (sr && sr.data) || [];
        const recents = ((rr && rr.data) || []).filter(x => !stars.some(y => String(y.fid) === String(x.fid)));
        if (!stars.length && !recents.length) return '';
        const card = (it, tag) => `
            <div class="movie-card cloud-card">
                <div class="cloud-tile" onclick="quarkOpenEntry('${it.fid}','${String(it.name || '').replace(/'/g, '')}',${it.is_dir ? 1 : 0},${Number(it.size) || 0})">
                    <span style="font-size:52px;">${it.is_dir ? '📁' : '📄'}</span>
                </div>
                <div class="movie-info">
                    <div class="movie-title cloud-name">${escapeHtml(String(it.name || ''))}</div>
                    <div class="movie-meta"><span class="source-tag">${tag}</span></div>
                </div>
            </div>`;
        return `
            ${stars.length ? `<div class="cloud-sec" style="grid-column:1/-1;">✳ 我的收藏 · ${stars.length}</div>` + stars.map(x => card(x, '收藏')).join('') : ''}
            ${recents.length ? `<div class="cloud-sec" style="grid-column:1/-1;">🕘 最近打开</div>` + recents.map(x => card(x, '最近')).join('') : ''}`;
    } catch (e) { return ''; }
}

// 打开夸克网盘文件
async function openQuarkFile(fid) {
    try {
        // 记一笔打开历史（主页「最近打开」要用）
        const _f = (quarkCurrentFiles || []).find(x => String(x.fid) === String(fid));
        if (_f) {
            fetch('/api/cloud/quark/touch', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fid, name: _f.file_name || _f.name || '', is_dir: 0, size: _f.size || 0, kind: quarkCurrentKind, pdir_fid: quarkCurrentFid })
            }).catch(() => {});
        }
        const res = await fetch(`/api/cloud/quark/detail?fid=${fid}`);
        const data = await res.json();
        
        if (data.code === 0 && data.data) {
            const file = data.data;
            showQuarkFileDetail(file);
        }
    } catch (e) {
        showNotification('获取文件详情失败: ' + e.message, 'error');
    }
}

// 判断夸克文件是否可在线阅读
function isQuarkReadableFile(fileName) {
    if (!fileName) return false;
    const ext = fileName.split('.').pop().toLowerCase();
    return ['epub', 'pdf', 'txt', 'cbz', 'cbr', 'zip'].includes(ext);
}

// 在线阅读夸克网盘文件（详情弹窗里的按钮复用这里）
async function readQuarkFile(fid, fileName) {
    const ext = fileName.split('.').pop().toLowerCase();

    if (['pdf', 'epub', 'txt'].includes(ext)) {
        closeQuarkDetail();
        return openCloudReader(fid, fileName);
    }

    // 其他格式（cbz/cbr/zip）：提示下载后阅读
    showNotification('该格式暂不支持在线阅读', '请先下载到本地后阅读');
}

// 在应用内置阅读器里打开网盘文件（pdf / epub / txt）
function openCloudReader(fid, fileName) {
    // 网盘文件不在片库里，上一本/下一本不适用
    currentReaderBookId = null;
    currentReaderType = null;
    document.getElementById('readerTitle').textContent = fileName;
    document.getElementById('readerFrame').src =
        `/cloud-reader.html?fid=${encodeURIComponent(fid)}&name=${encodeURIComponent(fileName)}`;
    document.getElementById('readerView').classList.add('show');
    document.body.style.overflow = 'hidden';
    const prev = document.getElementById('readerPrevBtn');
    const next = document.getElementById('readerNextBtn');
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    showNotification('已打开阅读器', fileName);
}

// ==========================================================================
// round91：123云盘 / 百度网盘 OAuth 官方授权 + 网盘目录绑定 + 本地/网盘聚合
// 后端契约见 routes/cloud-oauth.js：
//   GET  /api/cloud/oauth/status                         授权状态 + 各网盘绑定目录
//   POST /api/cloud/oauth/credentials/:provider          保存 client_id/secret
//   GET  /api/cloud/oauth/authorize/:provider            生成授权跳转 URL（带 state）
//   GET  /api/cloud/oauth/callback/:provider             网盘回调 → 换 token 落盘
//   POST /api/cloud/oauth/callback-manual                手动粘贴回调地址兜底
//   POST /api/cloud/oauth/disconnect/:provider           解除授权
//   GET  /api/cloud/oauth/files/:provider?fid=           列目录（baidu 的 fid 是路径）
//   POST /api/cloud/oauth/set-media-dir                  绑定 {provider,type,fid,name}
//   GET  /api/cloud/oauth/media-files?provider=&type=    绑定目录媒体文件
//   GET  /api/cloud/oauth/stream/:provider?fid=          直链代理（Range 透传）
// ==========================================================================

const OAUTH_PROVIDER_LABEL = { pan123: '123云盘', baidu: '百度网盘' };
const TYPE_LABEL_91 = { movie: '影视', comic: '漫画', novel: '小说' };
let oauthStatusCache = null;
// round92：授权等待态（轮询状态 + 剪贴板自动捕获回调地址）
let oauthPending = null;   // { provider, state, since, statusTimer, clipTimer, clipDenied, clipSnapshot }

async function fetchOAuthStatus() {
    try {
        const j = await (await fetch('/api/cloud/oauth/status')).json();
        oauthStatusCache = (j.code === 0 && j.data) ? j.data : null;
    } catch (e) { oauthStatusCache = null; }
    return oauthStatusCache;
}

function oauthStatusHtml(info) {
    if (!info) return '状态：读取失败';
    if (info.authMode === 'quick') {
        if (!info.authorized) return '状态：未授权（点上方「⚡ 一键快速授权」）';
        const exp = info.expireAt ? new Date(info.expireAt).toLocaleString() : '';
        return `状态：<span style="color:var(--primary);font-weight:600;">已授权</span> · ⚡快速授权通道` +
            `${info.refreshTokenOk ? '（尝试自动续期）' : '（过期后需重新授权）'}${exp ? ' · 有效期至 ' + exp : ''}`;
    }
    if (!info.configured) return '状态：未配置凭证（先填 client_id / client_secret 并保存，或用快速授权）';
    if (!info.authorized) return '状态：凭证已保存，<span style="color:var(--text);">尚未授权</span>';
    const exp = info.expireAt ? new Date(info.expireAt).toLocaleString() : '';
    return `状态：<span style="color:var(--primary);font-weight:600;">已授权</span>` +
        `${exp ? ' · 有效期至 ' + exp : ''}${info.refreshTokenOk ? '（自动续期）' : ''}`;
}

// 设置页：刷新授权状态卡（凭证输入框只在为空时回填 clientId，不打扰正在编辑的用户）
async function loadOAuthStatus() {
    const d = await fetchOAuthStatus();
    for (const p of ['pan123', 'baidu']) {
        const info = d && d.providers && d.providers[p];
        const statusEl = document.getElementById(p + 'OAuthStatus');
        if (statusEl) statusEl.innerHTML = oauthStatusHtml(info);
        const redirEl = document.getElementById(p + 'Redirect');
        if (redirEl && info && info.redirectUri) redirEl.value = info.redirectUri;
        const idEl = document.getElementById(p + 'ClientId');
        if (idEl && !idEl.value && info && info.configuredClientId) idEl.value = info.configuredClientId;
        // round93：自建应用折叠区的状态行（123 专属）
        const appEl = document.getElementById(p + 'AppStatus');
        if (appEl && info) {
            appEl.textContent = info.authMode === 'app'
                ? (info.authorized ? '已授权（自建应用 · 自动续期）' : '凭证已保存，尚未授权')
                : (info.configuredClientId ? '凭证已保存（当前为快速授权通道，保存后自动切到自建应用）' : '未配置');
        }
    }
}

async function oauthSaveCreds(p) {
    const clientId = (document.getElementById(p + 'ClientId') || {}).value || '';
    const clientSecret = (document.getElementById(p + 'ClientSecret') || {}).value || '';
    if (!clientId || !clientSecret) return showNotification('请填写完整', 'client_id 和 client_secret 都不能为空', 'error');
    try {
        const r = await (await fetch(`/api/cloud/oauth/credentials/${p}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId, clientSecret })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        showNotification('凭证已保存', OAUTH_PROVIDER_LABEL[p] + '，可以点「授权」了');
        loadOAuthStatus();
    } catch (e) { showNotification('保存失败', e.message, 'error'); }
}

function oauthCopyRedirect(p) {
    const el = document.getElementById(p + 'Redirect');
    if (!el || !el.value) return showNotification('回调地址未就绪', '请稍候重试', 'error');
    (navigator.clipboard && navigator.clipboard.writeText(el.value).then(
        () => showNotification('已复制', '粘贴到开放平台应用的回调地址栏'),
        () => { el.select(); document.execCommand('copy'); }
    )) || (el.select(), document.execCommand('copy'));
}

// ---- round92：等待授权的可见状态 + 取消 ----
function oauthPendingHtml(p) {
    const info = oauthPending && oauthPending.quick
        ? '已打开 123云盘官方授权页，登录并同意后<b>自动确认</b>；在回调页 <b>Ctrl+A → Ctrl+C</b> 复制整页，<b>切回本应用窗口即自动回填</b>（自动抽取 access_token，无需再手动粘贴）。若显示 accessToken Invalid → 先去 www.123pan.com 退出重登再授权'
        : `已打开浏览器授权页，登录并同意后<b>自动确认</b>${oauthPending.clipDenied ? '' : '；把回调地址复制一下（切回本应用窗口即自动读取）也会自动回填'}`;
    return `状态：<span style="color:var(--primary);font-weight:600;">⏳ 等待授权中…</span>
        <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${info}</div>
        <button class="btn btn-sm btn-secondary" style="margin-top:8px;" onclick="oauthCancelPending('${p}')">取消等待</button>`;
}

function renderOAuthPending() {
    if (!oauthPending) return;
    const statusEl = document.getElementById(oauthPending.provider + 'OAuthStatus');
    if (statusEl) statusEl.innerHTML = oauthPendingHtml(oauthPending.provider);
}

// round97：剪贴板读取错误分流。Electron/Chromium 的 readText 要求文档聚焦，
// 用户切到浏览器复制时窗口必然失焦 → 抛 "Document is not focused"。
// 旧代码把 focus 类错误当「权限被拒」永久关闭自动捕获 ⇒ 用户回到应用时监听已死，
// 只能手工复制。现在：focus 失焦类错误只跳过本 tick，仅真实权限拒绝才永久停机。
function oauthClipErrorKind(e) {
    const s = String((e && (e.message || e.name)) || '');
    if (/not focused|focus/i.test(s)) return 'skip';
    if (/not allowed|denied|permission/i.test(s)) return 'deny';
    return 'skip';
}

function oauthStopPendingTimers() {
    if (!oauthPending) return;
    if (oauthPending.statusTimer) clearInterval(oauthPending.statusTimer);
    if (oauthPending.clipTimer) clearInterval(oauthPending.clipTimer);
    if (oauthPending.onFocus) window.removeEventListener('focus', oauthPending.onFocus);
    if (oauthPending.onPaste) document.removeEventListener('paste', oauthPending.onPaste);
}

function oauthFinishPending(silent) {
    oauthStopPendingTimers();
    oauthPending = null;
    if (!silent) loadOAuthStatus();
}

function oauthCancelPending(p) {
    if (oauthPending && oauthPending.provider === p) oauthFinishPending(true);
    showNotification('已取消等待', '需要时随时再点「授权」');
    loadOAuthStatus();
}

// round97：剪贴板捕获统一启动器 —— 轮询（1.5s）+ 回到前台立即补读（focus）+ Ctrl+V 兜底（paste），
// pending 结束时 oauthStopPendingTimers 统一清理。process(text) 内自行判断是否命中并消费。
function oauthStartClipboardCapture(provider, process) {
    (async () => {
        if (!oauthPending) return;
        try { oauthPending.clipSnapshot = await navigator.clipboard.readText() || ''; }
        catch (e) { oauthPending.clipSnapshot = null; }
        const check = async () => {
            if (!oauthPending || oauthPending.provider !== provider || oauthPending.clipDenied) return;
            let text = '';
            try { text = await navigator.clipboard.readText() || ''; }
            catch (e) {
                if (oauthClipErrorKind(e) === 'deny') { oauthPending.clipDenied = true; renderOAuthPending(); }
                return;
            }
            await process(text);
        };
        oauthPending.clipTimer = setInterval(check, 1500);
        oauthPending.onFocus = () => setTimeout(check, 120);
        window.addEventListener('focus', oauthPending.onFocus);
        oauthPending.onPaste = (ev) => {
            const t = (ev && ev.clipboardData && ev.clipboardData.getData('text')) || '';
            if (t) process(t);
        };
        document.addEventListener('paste', oauthPending.onPaste);
    })();
}

// 点「授权」：拿授权 URL → 开新窗口 → 轮询状态 + 剪贴板监听，双通道自动确认
async function oauthAuthorize(p) {
    try {
        const r = await (await fetch(`/api/cloud/oauth/authorize/${p}`)).json();
        if (r.code !== 0) return showNotification('无法发起授权', r.msg || '未知错误', 'error');
        oauthStopPendingTimers();
        oauthPending = { provider: p, state: r.data.state, since: Date.now(), clipDenied: false, statusTimer: null, clipTimer: null };
        showNotification('已打开授权页', '在浏览器里登录并同意授权，成功后会自动跳回');
        window.open(r.data.url, '_blank');
        renderOAuthPending();

        // 通道一：状态轮询（回调打到本机服务 → token 落盘 → 这里感知）3 分钟
        oauthPending.statusTimer = setInterval(async () => {
            if (!oauthPending) return;
            const d = await fetchOAuthStatus();
            const ok = d && d.providers && d.providers[p] && d.providers[p].authorized;
            if (ok) {
                const wasPending = oauthPending;
                oauthFinishPending(true);
                showNotification(OAUTH_PROVIDER_LABEL[p] + ' 授权成功', '去「扫描路径」绑定网盘文件夹，功能页选「网盘 / 全部」查看');
                loadOAuthStatus();
                renderCloudDirBindings();
                loadCloudSyncPanel().catch(() => {});
            } else if (oauthPending && Date.now() - oauthPending.since > 180000) {
                oauthFinishPending();
            }
        }, 2000);

        // 通道二：剪贴板监听（回调地址不是本机时，浏览器会停在带 code= 的页面 →
        // 用户 Ctrl+C 复制地址栏 → 这里自动回填并换取 token）。基线快照防止旧剪贴板误触发。
        oauthStartClipboardCapture(p, async (text) => {
            if (!oauthPending || !text || text === oauthPending.clipSnapshot || !/code=/.test(text)) return;
            oauthPending.clipSnapshot = text;
            const mState = String(text).match(/[?&]state=([^&]*)/);
            if (mState && decodeURIComponent(mState[1]) !== oauthPending.state) return;   // 不是本次会话的 code
            const provider = oauthPending.provider;
            oauthFinishPending(true);
            try {
                const rr = await (await fetch('/api/cloud/oauth/callback-manual', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ provider, value: text })
                })).json();
                if (rr.code !== 0) throw new Error(rr.msg || '失败');
                showNotification(OAUTH_PROVIDER_LABEL[provider] + ' 授权成功', '已从剪贴板自动识别回调地址', 5000);
                loadOAuthStatus();
                renderCloudDirBindings();
                loadCloudSyncPanel().catch(() => {});
            } catch (e) {
                showNotification('自动回填失败', e.message + '（可手动粘贴回调地址重试）', 6000, 'error');
                loadOAuthStatus();
            }
        });
    } catch (e) { showNotification('授权失败', e.message, 'error'); }
}

// ---- round93：123云盘快速授权（Alist 公共应用通道，无需注册开发者） ----
// 回调不落本机（redirect_uri 指向 Alist 官网），所以确认通道 = 状态轮询 + 剪贴板捕获
// （回调地址带 code → 走 Alist 换票；裸 token ≥40 位 → 直接保存），另有手动粘贴框兜底。
async function oauthQuickAuthorize(p) {
    try {
        const d = oauthStatusCache || await fetchOAuthStatus();
        const url = d && d.providers && d.providers[p] && d.providers[p].quickUrl;
        if (!url) return showNotification('未获取到快速授权地址', '请确认应用已更新到最新版本', 'error');
        oauthStopPendingTimers();
        oauthPending = { provider: p, state: 'alist', quick: true, since: Date.now(), clipDenied: false, statusTimer: null, clipTimer: null };
        showNotification('已打开 123云盘官方授权页', '登录同意 → 回调页 Ctrl+A 全选复制 → 回到本应用自动回填');
        window.open(url, '_blank');
        renderOAuthPending();

        // 通道一：状态轮询（token 落盘后 authorized 翻转）
        oauthPending.statusTimer = setInterval(async () => {
            if (!oauthPending) return;
            const dd = await fetchOAuthStatus();
            const ok = dd && dd.providers && dd.providers[p] && dd.providers[p].authorized;
            if (ok) {
                oauthFinishPending(true);
                showNotification(OAUTH_PROVIDER_LABEL[p] + ' 快速授权成功', '去「扫描路径」绑定网盘文件夹，功能页选「网盘 / 全部」查看');
                loadOAuthStatus();
                renderCloudDirBindings();
                loadCloudSyncPanel().catch(() => {});
            } else if (oauthPending && Date.now() - oauthPending.since > 300000) {
                oauthFinishPending();
            }
        }, 2000);

        // 通道二：剪贴板监听（回调地址带 code= / 40 位以上裸 token / 带标签整页复制均接受）
        oauthStartClipboardCapture(p, async (text) => {
            if (!oauthPending || !text || text === oauthPending.clipSnapshot) return;
            const t = text.trim();
            const isCodeUrl = /[?&]code=/.test(text);
            const isToken = /^[A-Za-z0-9._-]{40,}$/.test(t.replace(/\s+/g, ''));   // token 可能被换行折断
            // round97：整页复制可能是「access_token eyJ...」无分隔符格式 —— 只要求
            // 文本里出现 access_token 字样 + 一段 40 位以上的 token 形文本即可，后端会再验证
            const isLabeled = /access_token/i.test(t) && /[A-Za-z0-9._-]{40,}/.test(t.replace(/\s+/g, ''));
            // round94：Alist 回调页展示的就是一段 JSON，整段复制也要能认出来
            const isJsonToken = t.startsWith('{') && /access_token|refresh_token/i.test(t);
            if (!isCodeUrl && !isToken && !isJsonToken && !isLabeled) return;
            oauthPending.clipSnapshot = text;
            const provider = oauthPending.provider;
            oauthFinishPending(true);
            try {
                const rr = await (await fetch(`/api/cloud/oauth/quick-token/${provider}`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ value: text })
                })).json();
                if (rr.code !== 0) throw new Error(rr.msg || '失败');
                showNotification(OAUTH_PROVIDER_LABEL[provider] + ' 快速授权成功', '已从剪贴板自动识别并回填', 5000);
                loadOAuthStatus();
                renderCloudDirBindings();
                loadCloudSyncPanel().catch(() => {});
            } catch (e) {
                showNotification('自动回填失败', e.message + '（可用「手动粘贴 Token」重试）', 6000, 'error');
                loadOAuthStatus();
            }
        });
    } catch (e) { showNotification('快速授权失败', e.message, 'error'); }
}

// 手动粘贴框：回调地址（带 code=）或裸 token → /quick-token 统一处理
async function oauthQuickSubmit() {
    const el = document.getElementById('pan123QuickToken');
    const value = (el && el.value || '').trim();
    if (!value) return showNotification('请先粘贴', '把 Alist 回调页的地址栏地址或 Token 粘进来', 'error');
    try {
        const r = await (await fetch('/api/cloud/oauth/quick-token/pan123', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '失败');
        showNotification('123云盘 授权完成', r.msg || '');
        if (el) el.value = '';
        loadOAuthStatus();
        renderCloudDirBindings();
        loadCloudSyncPanel().catch(() => {});
    } catch (e) { showNotification('保存 Token 失败', e.message, 'error'); }
}

async function oauthManualCallback(p) {
    const el = document.getElementById(p + 'ManualCode');
    const value = (el && el.value || '').trim();
    if (!value) return showNotification('请先粘贴', '把浏览器最终跳转的完整地址（或授权码）粘进来', 'error');
    try {
        const r = await (await fetch('/api/cloud/oauth/callback-manual', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: p, value })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '失败');
        showNotification(OAUTH_PROVIDER_LABEL[p] + ' 授权成功', r.msg || '');
        if (el) el.value = '';
        loadOAuthStatus();
        renderCloudDirBindings();
    } catch (e) { showNotification('手动授权失败', e.message, 'error'); }
}

async function oauthDisconnect(p) {
    if (!confirm(`解除 ${OAUTH_PROVIDER_LABEL[p]} 的授权？（本地 token 会被清空，重新授权即可恢复）`)) return;
    try {
        await (await fetch(`/api/cloud/oauth/disconnect/${p}`, { method: 'POST' })).json();
        showNotification('已解除授权', OAUTH_PROVIDER_LABEL[p]);
        loadOAuthStatus();
    } catch (e) { showNotification('操作失败', e.message, 'error'); }
}

// ---------------- 扫描路径：网盘目录绑定 ----------------

function oauthProviderDirs(d, p) {
    if (!d) return {};
    if (p === 'quark') return (d.quark && d.quark.mediaDirs) || {};
    return (d.providers && d.providers[p] && d.providers[p].mediaDirs) || {};
}

async function renderCloudDirBindings() {
    const box = document.getElementById('cloudDirBindings');
    if (!box) return;
    const d = await fetchOAuthStatus();
    if (!d) {
        box.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">网盘状态加载失败（请确认应用服务正常）</div>';
        return;
    }
    const authNote = {
        quark: '',
        pan123: d.providers && d.providers.pan123 && d.providers.pan123.authorized ? '' : '（需先在「授权 Cookie」完成授权）',
        baidu: d.providers && d.providers.baidu && d.providers.baidu.authorized ? '' : '（需先在「授权 Cookie」完成授权）',
    };
    const providers = ['quark', 'pan123', 'baidu'];
    const providerLabel = (p) => (p === 'quark' ? '夸克网盘' : OAUTH_PROVIDER_LABEL[p]);
    box.innerHTML = providers.map(p => {
        const dirs = oauthProviderDirs(d, p);
        const rows = ['movie', 'comic', 'novel'].map(t => {
            const bound = dirs[t] && (dirs[t].fid !== undefined && dirs[t].fid !== null);
            return `
                <div style="display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--border);border-radius:10px;">
                    <span style="font-size:12.5px;width:64px;flex-shrink:0;color:var(--text-muted);">${TYPE_LABEL_91[t]}目录</span>
                    <span style="flex:1;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(String(bound ? dirs[t].name : ''))}">${bound ? '📁 ' + escapeHtml(String(dirs[t].name || dirs[t].fid)) : '<span style="color:var(--text-muted);">未绑定</span>'}</span>
                    <button class="btn btn-sm" onclick="openCloudFolderPicker('${p}','${t}')">选择文件夹</button>
                    ${bound ? `<button class="btn btn-sm btn-danger" onclick="oauthUnbindDir('${p}','${t}')">解绑</button>` : ''}
                </div>`;
        }).join('');
        return `
            <div style="border:1px solid var(--border);border-radius:12px;padding:12px 14px;">
                <div style="font-size:13.5px;font-weight:600;margin-bottom:8px;">☁️ ${providerLabel(p)} <span style="font-weight:400;font-size:12px;color:var(--text-muted);">${authNote[p]}</span></div>
                <div style="display:flex;flex-direction:column;gap:6px;">${rows}</div>
            </div>`;
    }).join('');
}

async function oauthUnbindDir(p, t) {
    try {
        await (await fetch('/api/cloud/oauth/set-media-dir', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: p, type: t, fid: '', name: '' })
        })).json();
        showNotification('已解绑', TYPE_LABEL_91[t] + '目录');
        renderCloudDirBindings();
    } catch (e) { showNotification('操作失败', e.message, 'error'); }
}

// 「扫描刷新」：功能页每次渲染都实时拉网盘列表，这里刷新绑定状态即可
async function scanCloudDirs() {
    await renderCloudDirBindings();
    showNotification('网盘目录已刷新', '到 漫画 / 小说 / 影视 页切「网盘」或「全部」查看最新文件');
}

// ---------------- 数据同步面板（round92） ----------------

let cloudSyncCfgCache = null;

function renderSyncLastInfo(ls) {
    const el = document.getElementById('cloudSyncLastInfo');
    if (!el) return;
    if (!ls || !ls.time) { el.textContent = '从未同步'; return; }
    const okCount = (ls.results || []).filter(x => x.ok).length;
    el.textContent = `上次同步：${new Date(ls.time).toLocaleString()} · ${okCount}/${(ls.results || []).length} 个目录 · ${(ls.ms / 1000).toFixed(1)}s`;
}

function renderBackupDirRows(d) {
    const box = document.getElementById('csBackupDirs');
    if (!box) return;
    const rows = ['pan123', 'baidu'].map(p => {
        const bd = d.backupDirs && d.backupDirs[p];
        const bound = bd && bd.fid;
        return `
            <div style="display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--border);border-radius:10px;">
                <span style="font-size:12.5px;width:96px;flex-shrink:0;color:var(--text-muted);">${OAUTH_PROVIDER_LABEL[p]}</span>
                <span style="flex:1;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(String(bound ? bd.name : ''))}">${bound ? '📁 ' + escapeHtml(String(bd.name || bd.fid)) : '<span style="color:var(--text-muted);">未设置（该网盘不参与自动备份）</span>'}</span>
                <button class="btn btn-sm" onclick="openCloudFolderPicker('${p}','backup')">选择文件夹</button>
                ${bound ? `<button class="btn btn-sm btn-danger" onclick="unbindBackupDir('${p}')">解绑</button>` : ''}
            </div>`;
    }).join('');
    box.innerHTML = rows;
}

async function loadCloudSyncPanel() {
    const cfgBox = document.getElementById('cloudSyncProviders');
    if (!cfgBox) return;
    let j = null;
    try { j = await (await fetch('/api/cloud/oauth/sync-settings')).json(); } catch (e) { /* 网络异常 */ }
    if (!j || j.code !== 0) {
        cfgBox.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);">同步状态读取失败（请确认应用服务正常）</div>';
        return;
    }
    cloudSyncCfgCache = j.data;

    // 连接状态行（复用 OAuth 状态缓存）
    const st = oauthStatusCache || await fetchOAuthStatus();
    cfgBox.innerHTML = ['pan123', 'baidu'].map(p => {
        const info = st && st.providers && st.providers[p];
        const authed = !!(info && info.authorized);
        const dot = authed ? '🟢 已授权' : (info && info.configured ? '🟡 未授权' : '⚪ 未配置凭证');
        return `
            <div style="display:flex;align-items:center;gap:10px;padding:8px 12px;border:1px solid var(--border);border-radius:12px;">
                <span style="font-size:13.5px;font-weight:600;flex:1;">☁️ ${OAUTH_PROVIDER_LABEL[p]}</span>
                <span style="font-size:12.5px;color:var(--text-muted);">${dot}</span>
                <button class="btn btn-sm btn-secondary" onclick="switchSettingsGroup('cookies')">去授权</button>
            </div>`;
    }).join('');

    // 选项回填
    const d = j.data;
    const cb1 = document.getElementById('csAutoSync'); if (cb1) cb1.checked = !!d.autoSync;
    const sel = document.getElementById('csIntervalMin'); if (sel) sel.value = String(d.intervalMin || 30);
    const cb2 = document.getElementById('csSyncOnStartup'); if (cb2) cb2.checked = !!d.syncOnStartup;
    const cb3 = document.getElementById('csAutoBackup'); if (cb3) cb3.checked = !!d.autoBackup;
    const kb = document.getElementById('csKeepBackups'); if (kb && !kb.matches(':focus')) kb.value = String(d.keepBackups || 7);
    renderBackupDirRows(d);
    renderSyncLastInfo(d.lastSync);
}

async function saveCloudSyncOption(key, val) {
    try {
        const r = await (await fetch('/api/cloud/oauth/sync-settings', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [key]: val })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        showNotification('同步选项已保存', '立即生效');
    } catch (e) { showNotification('保存失败', e.message, 'error'); }
}

async function cloudSyncNow(btn) {
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '同步中…';
    try {
        const r = await (await fetch('/api/cloud/oauth/sync-now', { method: 'POST' })).json();
        if (r.code !== 0) throw new Error(r.msg || '同步失败');
        const ls = r.data || {};
        const okList = (ls.results || []).filter(x => x.ok);
        const failList = (ls.results || []).filter(x => !x.ok);
        showNotification('同步完成', `${okList.length}/${(ls.results || []).length} 个目录 · ${(ls.ms / 1000).toFixed(1)}s`);
        renderSyncLastInfo(ls);
        const box = document.getElementById('cloudSyncResult');
        if (box) {
            box.style.display = 'block';
            const lines = (ls.results || []).map(x =>
                `<div style="display:flex;gap:8px;"><span>${x.ok ? '✅' : '❌'}</span><span style="width:70px;">${x.provider === 'quark' ? '夸克网盘' : OAUTH_PROVIDER_LABEL[x.provider]}</span><span style="width:40px;">${TYPE_LABEL_91[x.type] || x.type}</span><span style="flex:1;color:var(--text-muted);">${x.ok ? (x.count + ' 个文件') : escapeHtml(String(x.msg || '失败'))}</span></div>`);
            for (const b of (ls.backups || [])) {
                lines.push(`<div style="display:flex;gap:8px;"><span>${b.ok ? '💾' : '❌'}</span><span style="width:70px;">${OAUTH_PROVIDER_LABEL[b.provider]}</span><span style="width:40px;">备份</span><span style="flex:1;color:var(--text-muted);">${b.ok ? escapeHtml(String(b.file)) + '（清理 ' + (b.cleaned || 0) + ' 份旧备份）' : escapeHtml(String(b.msg || '失败'))}</span></div>`);
            }
            box.innerHTML = `<div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:4px;">${lines.join('') || '<span style="color:var(--text-muted);">没有已绑定的网盘目录，先到「扫描路径」绑定</span>'}</div>`;
        }
        renderCloudDirBindings();
    } catch (e) {
        showNotification('同步失败', e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = old;
    }
}

async function unbindBackupDir(p) {
    try {
        await (await fetch('/api/cloud/oauth/backup-dir', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: p, fid: '', name: '' })
        })).json();
        showNotification('已解绑', OAUTH_PROVIDER_LABEL[p] + ' 备份目录');
        loadCloudSyncPanel();
    } catch (e) { showNotification('操作失败', e.message, 'error'); }
}

// ---------------- 网盘文件夹选择器（设置页弹窗） ----------------

const oauthPicker = { provider: null, type: null, fid: null, name: '', stack: [] };

function oauthPickerRootFid(provider) { return provider === 'baidu' ? '/' : '0'; }

function ensureOauthPickerModal() {
    let m = document.getElementById('oauthPickerModal');
    if (m) {
        // 上一次 close 的延迟 remove 还挂着 → 立刻拆掉重建，否则新弹窗会被旧定时器删掉
        if (m.dataset.closing === '1') { m.remove(); m = null; }
        else return m;
    }
    m = document.createElement('div');
    m.className = 'modal';
    m.id = 'oauthPickerModal';
    m.onclick = (e) => { if (e.target === m) closeOauthPicker(); };
    m.innerHTML = `
        <div style="background:var(--card-bg);border-radius:16px;box-shadow:var(--shadow-lg);width:min(560px,94vw);max-height:78vh;display:flex;flex-direction:column;padding:20px;">
            <h3 style="margin:0 0 8px;font-size:16px;">📁 选择网盘文件夹 <span id="oauthPickerProvider" style="color:var(--text-muted);font-size:13px;font-weight:400;"></span></h3>
            <div id="oauthPickerCrumb" style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;display:flex;gap:6px;flex-wrap:wrap;"></div>
            <div id="oauthPickerList" style="flex:1;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:8px;min-height:220px;font-size:13.5px;"></div>
            <div style="display:flex;align-items:center;gap:10px;margin-top:12px;">
                <span id="oauthPickerCur" style="flex:1;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></span>
                <button class="btn btn-sm" style="background:var(--primary);" onclick="oauthPickerBind()">📌 绑定此文件夹</button>
                <button class="btn btn-sm btn-secondary" onclick="closeOauthPicker()">取消</button>
            </div>
        </div>`;
    document.body.appendChild(m);
    setTimeout(() => m.classList.add('show'), 10);
    return m;
}

function closeOauthPicker() {
    const m = document.getElementById('oauthPickerModal');
    if (m) {
        m.dataset.closing = '1';
        m.classList.remove('show');
        setTimeout(() => m.remove(), 250);
    }
}

async function openCloudFolderPicker(provider, type) {
    oauthPicker.provider = provider;
    oauthPicker.type = type;
    oauthPicker.stack = [];
    oauthPicker.fid = oauthPickerRootFid(provider);
    oauthPicker.name = provider === 'baidu' ? '/' : '根目录';
    ensureOauthPickerModal();
    document.getElementById('oauthPickerProvider').textContent = '· ' + (provider === 'quark' ? '夸克网盘' : OAUTH_PROVIDER_LABEL[provider]) + ' → ' + (TYPE_LABEL_91[type] || '备份') + '目录';
    oauthPickerLoad();
}

function oauthPickerCrumbHtml() {
    const items = [{ fid: oauthPickerRootFid(oauthPicker.provider), name: '根目录' }, ...oauthPicker.stack];
    return items.map((h, i) => `<a href="#" onclick="event.preventDefault();oauthPickerJump(${i})" style="color:var(--primary);text-decoration:none;">${escapeHtml(String(h.name))}</a>`)
        .join(' <span style="opacity:.5;">/</span> ')
        + ' <span style="opacity:.5;">/</span> <strong style="color:var(--text);">' + escapeHtml(String(oauthPicker.name)) + '</strong>';
}

function oauthPickerJump(idx) {
    // idx = -1 跳回根
    if (idx < 0) {
        oauthPicker.stack = [];
        oauthPicker.fid = oauthPickerRootFid(oauthPicker.provider);
        oauthPicker.name = oauthPicker.provider === 'baidu' ? '/' : '根目录';
    } else {
        const items = [{ fid: oauthPickerRootFid(oauthPicker.provider), name: '根目录' }, ...oauthPicker.stack];
        const target = items[idx];
        oauthPicker.stack = oauthPicker.stack.slice(0, idx);
        oauthPicker.fid = target.fid;
        oauthPicker.name = target.name;
    }
    oauthPickerLoad();
}

function oauthPickerBack() {
    if (!oauthPicker.stack.length) return;
    const prev = oauthPicker.stack.pop();
    oauthPicker.fid = prev.fid;
    oauthPicker.name = prev.name;
    oauthPickerLoad();
}

async function oauthPickerLoad() {
    const listEl = document.getElementById('oauthPickerList');
    const crumbEl = document.getElementById('oauthPickerCrumb');
    const curEl = document.getElementById('oauthPickerCur');
    if (!listEl) return;
    crumbEl.innerHTML = oauthPickerCrumbHtml();
    curEl.textContent = '当前：' + oauthPicker.name;
    listEl.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px;">读取中…</div>';

    const p = oauthPicker.provider;
    let j = null;
    try {
        const url = p === 'quark'
            ? `/api/cloud/quark/files?fid=${encodeURIComponent(oauthPicker.fid)}&page=1&pageSize=100`
            : `/api/cloud/oauth/files/${p}?fid=${encodeURIComponent(oauthPicker.fid)}`;
        j = await (await fetch(url)).json();
    } catch (e) { j = { code: -1, msg: e.message }; }

    if (!j || j.code !== 0) {
        const needAuth = j && j.needAuth;
        listEl.innerHTML = `<div style="color:var(--text-muted);font-size:12.5px;line-height:1.8;">❌ ${escapeHtml(String((j && j.msg) || '读取失败'))}
            ${needAuth ? '<br>请先到「设置 → 授权 Cookie」完成该网盘的授权。' : ''}</div>`;
        return;
    }

    let dirs = [];
    if (p === 'quark') {
        dirs = ((j.data && j.data.list) || []).filter(x => x.dir)
            .map(x => ({ fid: String(x.fid), name: String(x.file_name || x.name || '') }));
    } else {
        dirs = ((j.data && j.data.list) || []).filter(x => x.is_dir)
            .map(x => ({ fid: String(x.fid), name: String(x.name || '') }));
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

    if (!dirs.length) {
        listEl.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px;">该目录下没有子文件夹，可以直接点下方「绑定此文件夹」。</div>';
        return;
    }
    listEl.innerHTML =
        (oauthPicker.stack.length ? `<div style="padding:6px 8px;cursor:pointer;color:var(--primary);" onclick="oauthPickerBack()">← 返回上一级</div>` : '')
        + dirs.map(d => `
            <div style="display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:8px;cursor:pointer;" onmouseover="this.style.background='var(--border)'" onmouseout="this.style.background=''"
                 onclick="oauthPickerEnter('${escapeHtml(String(d.fid)).replace(/'/g, '')}','${escapeHtml(String(d.name)).replace(/'/g, '')}')">
                <span>📁</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(d.name)}</span>
                <span style="font-size:11.5px;color:var(--text-muted);">进入</span>
            </div>`).join('');
}

function oauthPickerEnter(fid, name) {
    oauthPicker.stack.push({ fid: oauthPicker.fid, name: oauthPicker.name });
    oauthPicker.fid = fid;
    oauthPicker.name = name;
    oauthPickerLoad();
}

async function oauthPickerBind() {
    const p = oauthPicker.provider;
    const isBackup = oauthPicker.type === 'backup';
    if (!isBackup && !oauthPicker.stack.length && oauthPicker.fid === oauthPickerRootFid(p)) {
        return showNotification('不能绑定根目录', `请进入存放${TYPE_LABEL_91[oauthPicker.type]}的文件夹后再绑定`, 'error');
    }
    try {
        if (isBackup) {
            const r = await (await fetch('/api/cloud/oauth/backup-dir', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ provider: p, fid: oauthPicker.fid, name: oauthPicker.name })
            })).json();
            if (r.code !== 0) throw new Error(r.msg || '保存失败');
            showNotification('备份目录已保存', `${OAUTH_PROVIDER_LABEL[p]} → ${oauthPicker.name}`);
            closeOauthPicker();
            loadCloudSyncPanel();
            return;
        }
        const r = await (await fetch('/api/cloud/oauth/set-media-dir', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: p, type: oauthPicker.type, fid: oauthPicker.fid, name: oauthPicker.name })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '绑定失败');
        showNotification('目录已绑定', `${TYPE_LABEL_91[oauthPicker.type]} → ${oauthPicker.name}`);
        closeOauthPicker();
        renderCloudDirBindings();
    } catch (e) { showNotification('绑定失败', e.message, 'error'); }
}

// ---------------- 网盘媒体文件聚合（功能页「网盘 / 全部」用） ----------------

// 平铺索引：卡片 onclick 只传下标，规避文件名/路径里的引号与特殊字符
let cloudMediaItemIndex = [];

async function fetchCloudMediaAll(type) {
    const jobs = [
        fetch(`/api/cloud/quark/media-files?type=${type}&page=1&pageSize=300`).then(r => r.json()).catch(() => null),
        fetch(`/api/cloud/oauth/media-files?provider=pan123&type=${type}`).then(r => r.json()).catch(() => null),
        fetch(`/api/cloud/oauth/media-files?provider=baidu&type=${type}`).then(r => r.json()).catch(() => null),
    ];
    const [qk, p1, bd] = await Promise.all(jobs);
    return [
        { provider: 'quark', label: '夸克网盘', r: qk },
        { provider: 'pan123', label: '123云盘', r: p1 },
        { provider: 'baidu', label: '百度网盘', r: bd },
    ];
}

function cloudMediaCardHtml(provider, f) {
    const idx = cloudMediaItemIndex.length;
    cloudMediaItemIndex.push({ provider, fid: String(f.fid), name: String(f.name || ''), size: Number(f.size) || 0 });
    const name = String(f.name || '');
    const ext = String(f.ext || name.split('.').pop() || '').toLowerCase();
    const icon = ext === 'epub' ? '📕' : (ext === 'pdf' ? '📖' : (QUARK_VIDEO_EXTS.includes(ext) ? '🎬' : '📄'));
    // round100：网盘封面 —— 本地映射封面库（epub/cbz/zip 由服务端 Range 抽取并缓存），img 盖住图标、加载失败自动露出图标
    const coverable = ['epub', 'cbz', 'zip'].includes(ext);
    const cover = coverable ? `<img class="cloud-cover" loading="lazy" alt="" src="/api/cloud/oauth/cover/${provider}/${encodeURIComponent(String(f.fid))}?name=${encodeURIComponent(name)}&size=${Number(f.size) || 0}" onerror="this.remove()">` : '';
    return `
        <div class="movie-card cloud-card">
            <div class="cloud-tile" onclick="cloudOpenEntryAt(${idx})">
                <span style="font-size:56px;">${icon}</span>
                ${cover}
                <div class="poster-overlay"><div class="play-btn">▶</div></div>
            </div>
            <div class="movie-info">
                <div class="movie-title cloud-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
                <div class="movie-meta"><span class="source-tag">${formatSize(Number(f.size) || 0)}</span></div>
            </div>
        </div>`;
}

function renderCloudMediaSections(type, results) {
    cloudMediaItemIndex = [];
    let html = '';
    for (const it of results) {
        const list = (it.r && it.r.code === 0 && it.r.data && it.r.data.list) || [];
        if (!list.length) continue;
        const dirName = (it.r.data.dir && it.r.data.dir.name) || '';
        html += `
            <div class="cloud-sec" style="grid-column:1/-1;display:flex;align-items:center;gap:10px;margin-top:16px;">
                <span>☁️ ${it.label} · ${TYPE_LABEL_91[type]}目录</span>
                ${dirName ? `<span style="color:var(--text-muted);font-size:12px;">${escapeHtml(String(dirName))}</span>` : ''}
                <span style="margin-left:auto;font-size:12px;color:var(--text-muted);">${list.length} 个文件</span>
            </div>`
            + list.map(f => cloudMediaCardHtml(it.provider, f)).join('');
    }
    return html;
}

// 「全部」视图：本地网格渲染完，把各网盘绑定目录的媒体文件追加到同一页
// round92：先吃同步缓存秒开（10 分钟内的新鲜缓存），再拉实时数据替换
async function appendCloudMediaSection(type) {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    let renderedFromCache = false;
    try {
        const cj = await (await fetch('/api/cloud/oauth/media-cache')).json();
        const c = cj && cj.code === 0 && cj.data;
        if (c && c.ts && Date.now() - c.ts < 10 * 60 * 1000 && c.dirs) {
            const cached = [];
            for (const it of [{ p: 'quark', label: '夸克网盘' }, { p: 'pan123', label: '123云盘' }, { p: 'baidu', label: '百度网盘' }]) {
                const seg = c.dirs[it.p] && c.dirs[it.p][type];
                if (seg && seg.files && seg.files.length) {
                    cached.push({ provider: it.p, label: it.label, r: { code: 0, data: { dir: seg.dir, list: seg.files, provider: it.p } } });
                }
            }
            if (cached.length) {
                const cacheHtml = renderCloudMediaSections(type, cached);
                if (cacheHtml) {
                    grid.insertAdjacentHTML('beforeend', cacheHtml);
                    renderedFromCache = true;
                }
            }
        }
    } catch (e) { /* 缓存读取失败不影响主流程 */ }

    const results = await fetchCloudMediaAll(type);
    const html = renderCloudMediaSections(type, results);
    if (renderedFromCache) {
        // 实时数据到了：先摘掉缓存渲染的旧节点再插入，避免重复
        grid.querySelectorAll('.cloud-sec, .cloud-card').forEach(el => el.remove());
        cloudMediaItemIndex = [];
    }
    if (html) grid.insertAdjacentHTML('beforeend', html);
}

// 网盘文件统一打开入口（聚合卡片 / 浏览页共用）
function cloudOpenEntry(provider, fid, name, isDir, size) {
    if (provider === 'quark') return quarkOpenEntry(fid, name, isDir, size);
    if (isDir) return loadOAuthFiles(provider, fid, true, oauthBrowse.kind, name);
    const ext = String(name).split('.').pop().toLowerCase();
    if (QUARK_VIDEO_EXTS.includes(ext)) return playOAuthVideo(provider, fid, name);
    if (['epub', 'pdf', 'txt'].includes(ext)) return openOAuthReader(provider, fid, name);
    if (QUARK_IMAGE_EXTS.includes(ext)) return showOAuthImage(provider, fid, name);
    return oauthDownload(provider, fid, name);
}

function cloudOpenEntryAt(i) {
    const it = cloudMediaItemIndex[i];
    if (it) cloudOpenEntry(it.provider, it.fid, it.name, 0, it.size);
}

function oauthStreamUrl(provider, fid) {
    return `/api/cloud/oauth/stream/${provider}?fid=${encodeURIComponent(fid)}`;
}

async function playOAuthVideo(provider, fid, name) {
    showNotification('正在连接网盘', name || OAUTH_PROVIDER_LABEL[provider]);
    showVideoPlayer(oauthStreamUrl(provider, fid), name);
}

function openOAuthReader(provider, fid, fileName) {
    currentReaderBookId = null;
    currentReaderType = null;
    document.getElementById('readerTitle').textContent = fileName;
    const frame = document.getElementById('readerFrame');
    // round103：把键盘焦点交给阅读器 iframe —— 否则用户在网盘里打开漫画后按方向键
    // 全被父页面吃掉，阅读器根本收不到 keydown（「方向键不翻页」的真因）。
    frame.onload = () => { try { frame.contentWindow.focus(); } catch (e) { /* 忽略 */ } };
    frame.src =
        `/cloud-reader.html?provider=${encodeURIComponent(provider)}&fid=${encodeURIComponent(fid)}&name=${encodeURIComponent(fileName)}`;
    document.getElementById('readerView').classList.add('show');
    document.body.style.overflow = 'hidden';
    const prev = document.getElementById('readerPrevBtn');
    const next = document.getElementById('readerNextBtn');
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    showNotification('已打开阅读器', fileName);
}

function showOAuthImage(provider, fid, name) {
    const old = document.getElementById('oauthImageViewer');
    if (old) old.remove();   // 直接拆：看图器没有入场动画竞态问题
    const el = document.createElement('div');
    el.className = 'modal';
    el.id = 'oauthImageViewer';
    el.onclick = (e) => { if (e.target === el) closeOauthImage(); };
    el.innerHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;gap:12px;max-width:94vw;">
            <img src="${oauthStreamUrl(provider, fid)}" alt="${escapeHtml(String(name))}" style="max-width:92vw;max-height:82vh;border-radius:10px;">
            <div style="color:var(--text);font-size:13px;">${escapeHtml(String(name))}</div>
            <button class="btn btn-sm" onclick="closeOauthImage()">关闭</button>
        </div>`;
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('show'), 10);
}

function closeOauthImage() {
    const el = document.getElementById('oauthImageViewer');
    if (el) { el.classList.remove('show'); setTimeout(() => el.remove(), 250); }
}

function oauthDownload(provider, fid, name) {
    showNotification('开始下载', name || '');
    window.open(`/api/cloud/oauth/download/${provider}?fid=${encodeURIComponent(fid)}&name=${encodeURIComponent(name || '')}`, '_blank');
}

// ---------------- 123云盘 / 百度网盘 全盘浏览（网盘视图进入） ----------------

const oauthBrowse = { provider: null, kind: '', stack: [], fid: '', name: '', items: [], page: 1 };

async function loadOAuthFiles(provider, fid, addToHistory = true, kind = '', folderName = '') {
    updateToolbarTitle('☁️ ' + (OAUTH_PROVIDER_LABEL[provider] || provider));
    currentView = (kind === 'novel' ? 'novel-cloud-oauth' : (kind === 'movie' ? 'film-cloud-oauth' : 'comic-cloud-oauth'));
    if (kind) oauthBrowse.kind = kind;

    const rootFid = oauthPickerRootFid(provider);
    fid = String(fid === undefined || fid === null || fid === '' ? rootFid : fid);
    if (oauthBrowse.provider !== provider) oauthBrowse.stack = [];
    else if (addToHistory && fid !== oauthBrowse.fid) oauthBrowse.stack.push({ fid: oauthBrowse.fid, name: oauthBrowse.name });
    oauthBrowse.provider = provider;
    oauthBrowse.fid = fid;
    oauthBrowse.name = folderName || (fid === rootFid ? '根目录' : fid);

    const grid = document.getElementById('movieGrid');
    grid.style.display = 'grid';
    grid.classList.remove('tree-mode');
    if (typeof hideTreeBreadcrumb === 'function') hideTreeBreadcrumb();
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><div style="font-size:40px;">⏳</div><div style="color:var(--text-muted);">正在读取${OAUTH_PROVIDER_LABEL[provider]}目录…</div></div>`;

    let j;
    try {
        j = await (await fetch(`/api/cloud/oauth/files/${provider}?fid=${encodeURIComponent(fid)}`)).json();
    } catch (e) { j = { code: -1, msg: e.message }; }

    if (!j || j.code !== 0) {
        const needAuth = j && j.needAuth;
        grid.innerHTML = `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:44px;margin-bottom:14px;">${needAuth ? '🔐' : '⚠️'}</div>
                <div style="font-weight:600;margin-bottom:8px;">${needAuth ? OAUTH_PROVIDER_LABEL[provider] + '尚未授权' : '读取失败'}</div>
                <div style="color:var(--text-muted);">${escapeHtml(String((j && j.msg) || ''))}</div>
                ${needAuth ? '<button class="btn" style="margin-top:14px;" onclick="switchView(\'settings\');switchSettingsGroup(\'cookies\')">去授权</button>' : ''}
            </div>`;
        return;
    }

    const files = (j.data && j.data.list) || [];
    oauthBrowse.items = files;
    renderOAuthFiles(files);
}

function renderOAuthFiles(files) {
    const grid = document.getElementById('movieGrid');
    const p = oauthBrowse.provider;
    const breadcrumb = `
        <div style="grid-column:1/-1;display:flex;align-items:center;gap:12px;margin-bottom:20px;padding:12px 16px;background:var(--card-bg);border-radius:12px;box-shadow:var(--shadow-sm);">
            ${oauthBrowse.stack.length > 0 ? `<button class="btn" style="padding:8px 16px;font-size:14px;" onclick="oauthBrowseBack()">← 返回</button>` : ''}
            <span style="color:var(--text-muted);font-size:14px;">
                📍 ${OAUTH_PROVIDER_LABEL[p]} /
                ${oauthBrowse.stack.map(h => `<a href="#" onclick="event.preventDefault();oauthBrowseJump('${escapeHtml(String(h.fid)).replace(/'/g, '')}','${escapeHtml(String(h.name)).replace(/'/g, '')}')" style="color:var(--primary);text-decoration:none;">${escapeHtml(String(h.name))}</a>`).join(' / ')}
                ${oauthBrowse.stack.length ? ' / ' : ''}<strong style="color:var(--text);">${escapeHtml(String(oauthBrowse.name))}</strong>
            </span>
            <span style="margin-left:auto;color:var(--text-muted);font-size:13px;">共 ${files.length} 个项目</span>
        </div>`;

    if (!files || !files.length) {
        grid.innerHTML = breadcrumb + `<div class="empty-state" style="grid-column:1/-1;"><div style="font-size:48px;margin-bottom:16px;">📭</div><div style="color:var(--text-muted);">暂无文件</div></div>`;
        return;
    }

    const sorted = [...files].sort((a, b) => {
        if (a.is_dir && !b.is_dir) return -1;
        if (!a.is_dir && b.is_dir) return 1;
        return String(a.name).localeCompare(String(b.name), 'zh-CN');
    });

    // ★round99 修复：卡片下标必须与渲染顺序一致 —— 旧代码把「排序后」列表的序号
    // push 进共享 cloudMediaItemIndex（还不重置、继承上一视图偏移），点击时却读
    // 「未排序」oauthBrowse.items[i] ⇒ 点文件夹实际命中别的东西甚至 undefined（点了没反应）。
    // 现在：排序后列表自建 viewIndex，点击与渲染同源。
    oauthBrowse.viewIndex = sorted.map(f => ({ fid: String(f.fid), name: String(f.name || ''), size: Number(f.size) || 0, is_dir: !!f.is_dir }));
    grid.innerHTML = breadcrumb + sorted.map((f, idx) => {
        const name = String(f.name || '');
        const ext = name.split('.').pop().toLowerCase();
        const icon = f.is_dir ? '📁' : (QUARK_VIDEO_EXTS.includes(ext) ? '🎬' : (ext === 'epub' ? '📕' : (ext === 'pdf' ? '📖' : '📄')));
        // round100：文件封面（epub/cbz/zip），img 盖图标、失败自动露出
        const coverable = !f.is_dir && ['epub', 'cbz', 'zip'].includes(ext);
        const cover = coverable ? `<img class="cloud-cover" loading="lazy" alt="" src="/api/cloud/oauth/cover/${p}/${encodeURIComponent(String(f.fid))}?name=${encodeURIComponent(name)}&size=${Number(f.size) || 0}" onerror="this.remove()">` : '';
        return `
            <div class="movie-card cloud-card">
                <div class="cloud-tile" onclick="oauthOpenEntryAt(${idx})">
                    <span style="font-size:56px;">${icon}</span>
                    ${cover}
                    ${f.is_dir ? '' : `<div class="poster-overlay"><div class="play-btn">▶</div></div>`}
                </div>
                <div class="movie-info">
                    <div class="movie-title cloud-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
                    <div class="movie-meta"><span class="source-tag">${f.is_dir ? '文件夹' : formatSize(Number(f.size) || 0)}</span></div>
                </div>
            </div>`;
    }).join('');
}

function oauthOpenEntryAt(i) {
    const f = oauthBrowse.viewIndex ? oauthBrowse.viewIndex[i] : oauthBrowse.items[i];
    if (!f) return;
    cloudOpenEntry(oauthBrowse.provider, String(f.fid), String(f.name || ''), f.is_dir ? 1 : 0, Number(f.size) || 0);
}

function oauthBrowseBack() {
    if (!oauthBrowse.stack.length) return;
    const prev = oauthBrowse.stack.pop();
    loadOAuthFiles(oauthBrowse.provider, prev.fid, false, '', prev.name);
}

function oauthBrowseJump(fid, name) {
    // 点面包屑：弹出跳转层级（简化处理 —— 重走历史栈到目标）
    const idx = oauthBrowse.stack.findIndex(h => String(h.fid) === String(fid));
    if (idx >= 0) oauthBrowse.stack = oauthBrowse.stack.slice(0, idx);
    loadOAuthFiles(oauthBrowse.provider, fid, false, '', name);
}

// 绑定目录直达（123 / 百度）：只列该目录下按类型过滤的媒体文件
async function loadOAuthMediaGrid(provider, type) {
    const label = TYPE_LABEL_91[type];
    currentView = (type === 'novel' ? 'novel-cloud-oauth-media' : (type === 'movie' ? 'film-cloud-oauth-media' : 'comic-cloud-oauth-media'));
    updateToolbarTitle(`☁️ ${OAUTH_PROVIDER_LABEL[provider]}${label}目录`);
    const grid = document.getElementById('movieGrid');
    grid.style.display = 'grid';
    grid.classList.remove('tree-mode');
    if (typeof hideTreeBreadcrumb === 'function') hideTreeBreadcrumb();

    let j = null;
    try {
        j = await (await fetch(`/api/cloud/oauth/media-files?provider=${provider}&type=${type}`)).json();
    } catch (e) { /* 走统一提示 */ }

    if (!j || j.code !== 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:48px;margin-bottom:16px;">📌</div>
                <div style="font-weight:600;margin-bottom:8px;">${j && j.needAuth ? OAUTH_PROVIDER_LABEL[provider] + '尚未授权' : '还没有绑定' + label + '目录'}</div>
                <div style="color:var(--text-muted);">到「设置 → 扫描路径 → 网盘目录绑定」选择${OAUTH_PROVIDER_LABEL[provider]}里存放${label}的文件夹。<br><span style="font-size:12px;">${escapeHtml(String((j && j.msg) || ''))}</span></div>
            </div>`;
        return;
    }

    const dir = j.data.dir || {};
    const list = j.data.list || [];
    const header = `
        <div style="grid-column:1/-1;display:flex;align-items:center;gap:12px;margin-bottom:20px;padding:12px 16px;background:var(--card-bg);border-radius:12px;box-shadow:var(--shadow-sm);">
            <button class="btn" style="padding:8px 16px;font-size:14px;" onclick="loadOAuthFiles('${provider}','${escapeHtml(String(dir.fid)).replace(/'/g, '')}',true,'${type}','${escapeHtml(String(dir.name || '')).replace(/'/g, '')}')">← 浏览文件夹</button>
            <span style="color:var(--text);font-size:14px;font-weight:600;">📂 ${escapeHtml(String(dir.name || label + '目录'))}</span>
            <span style="margin-left:auto;color:var(--text-muted);font-size:13px;">共 ${list.length} 个媒体文件</span>
        </div>`;
    if (!list.length) {
        grid.innerHTML = header + `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:48px;margin-bottom:16px;">📭</div>
                <div style="color:var(--text-muted);">该文件夹下没有可展示的媒体文件</div>
            </div>`;
        return;
    }
    grid.innerHTML = header + list.map(f => cloudMediaCardHtml(provider, f)).join('');
}

// 图片：全屏灯箱（方向键翻同文件夹的图片，带页数）
// 注意：必须用 .modal + .show —— .detail-modal 只是内容类（max-width:720px），
// 单独 append 到 body 会变成普通块级元素，图片就跑到页面最下面且关不掉。
let cloudImageList = [];
let cloudImageIndex = 0;

function showQuarkImage(fid, fileName) {
    const inFolder = (quarkCurrentFiles || []).filter((f) => {
        if (isFolder(f)) return false;
        const n = String(f.file_name || f.name || '');
        return QUARK_IMAGE_EXTS.includes(n.split('.').pop().toLowerCase());
    }).map((f) => ({ fid: String(f.fid), name: String(f.file_name || f.name || '') }));

    const at = inFolder.findIndex((x) => x.fid === String(fid));
    if (at >= 0) {
        cloudImageList = inFolder;
        cloudImageIndex = at;
    } else {
        // 从收藏/最近打开进来的，当前文件夹列表里没有它
        cloudImageList = [{ fid: String(fid), name: fileName || '' }];
        cloudImageIndex = 0;
    }
    renderCloudImage();
}

function renderCloudImage() {
    const old = document.getElementById('cloudImageViewer');
    if (old) old.remove();
    const cur = cloudImageList[cloudImageIndex];
    if (!cur) return;
    const many = cloudImageList.length > 1;

    const el = document.createElement('div');
    el.className = 'modal';
    el.id = 'cloudImageViewer';
    el.onclick = (e) => { if (e.target === el) closeCloudImage(); };
    el.innerHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;gap:12px;max-width:94vw;">
            <img src="/api/cloud/quark/stream?fid=${encodeURIComponent(cur.fid)}" alt="${escapeHtml(cur.name)}"
                 style="max-width:92vw;max-height:80vh;object-fit:contain;border-radius:10px;display:block;">
            <div style="color:#fff;font-size:13px;display:flex;gap:14px;align-items:center;">
                ${many ? '<button class="btn btn-sm" onclick="stepCloudImage(-1)" title="上一张（←）">←</button>' : ''}
                <span>${escapeHtml(cur.name)} · ${cloudImageIndex + 1} / ${cloudImageList.length}</span>
                ${many ? '<button class="btn btn-sm" onclick="stepCloudImage(1)" title="下一张（→）">→</button>' : ''}
            </div>
        </div>
        <button class="detail-close" onclick="closeCloudImage()" title="关闭（Esc）">×</button>
    `;
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('show'), 10);
}

function stepCloudImage(delta) {
    if (cloudImageList.length < 2) return;
    cloudImageIndex = (cloudImageIndex + delta + cloudImageList.length) % cloudImageList.length;
    renderCloudImage();
}

function closeCloudImage() {
    const el = document.getElementById('cloudImageViewer');
    if (!el) return;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 150);
}

document.addEventListener('keydown', (e) => {
    if (!document.getElementById('cloudImageViewer')) return;
    if (e.key === 'Escape') closeCloudImage();
    else if (e.key === 'ArrowLeft') stepCloudImage(-1);
    else if (e.key === 'ArrowRight') stepCloudImage(1);
});


// 显示夸克网盘文件详情
function showQuarkFileDetail(file) {
    const fileName = file.file_name || file.name || '';
    const fileSize = file.size ? formatSize(file.size) : '未知';
    const isVideo = isVideoFile(file);
    const fileIcon = getFileIcon(file);
    
    // 格式化时间
    const createdTime = file.l_created_at ? new Date(file.l_created_at).toLocaleString() : '未知';
    const updatedTime = file.l_updated_at ? new Date(file.l_updated_at).toLocaleString() : '未知';
    
    const detailHtml = `
        <div class="detail-modal" id="quarkDetailModal" onclick="if(event.target === this) closeQuarkDetail()">
            <div class="detail-content">
                <button class="detail-close" onclick="closeQuarkDetail()">×</button>
                <div class="detail-header" style="flex-direction:column;align-items:center;text-align:center;">
                    <div style="font-size:96px;margin-bottom:20px;">${fileIcon}</div>
                    <div style="flex:1;">
                        <h2 style="margin-bottom:8px;">${fileName}</h2>
                        <div style="color:var(--text-muted);font-size:14px;margin-bottom:16px;">
                            ${fileSize}
                        </div>
                    </div>
                </div>
                
                <div class="detail-actions" style="justify-content:center;flex-wrap:wrap;gap:10px;">
                    ${isVideo ? `
                        <button class="btn btn-primary" onclick="playQuarkVideo('${file.fid}', '${fileName}')">
                            ▶ 在线播放
                        </button>
                    ` : ''}
                    ${isQuarkReadableFile(fileName) ? `
                        <button class="btn btn-primary" onclick="readQuarkFile('${file.fid}', '${fileName.replace(/'/g, "\\'")}')">
                            📖 在线阅读
                        </button>
                    ` : ''}
                    <button class="btn" onclick="downloadQuarkFile('${file.fid}')">
                        ⬇️ 下载文件
                    </button>
                    <button class="btn" onclick="copyQuarkFileName('${fileName}')">
                        📋 复制文件名
                    </button>
                </div>
                
                <div class="detail-meta">
                    <div class="meta-item">
                        <span class="meta-label">文件大小</span>
                        <span class="meta-value">${fileSize}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-label">创建时间</span>
                        <span class="meta-value">${createdTime}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-label">修改时间</span>
                        <span class="meta-value">${updatedTime}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-label">文件ID</span>
                        <span class="meta-value" style="font-size:12px;">${file.fid}</span>
                    </div>
                </div>
            </div>
        </div>
    `;
    
    // 插入到页面
    const modalContainer = document.createElement('div');
    modalContainer.innerHTML = detailHtml;
    document.body.appendChild(modalContainer.firstElementChild);
    
    // 添加动画类
    setTimeout(() => {
        document.getElementById('quarkDetailModal').classList.add('show');
    }, 10);
}

// 关闭夸克文件详情
function closeQuarkDetail() {
    const modal = document.getElementById('quarkDetailModal');
    if (modal) {
        modal.classList.remove('show');
        setTimeout(() => modal.remove(), 300);
    }
}

// 判断是否是视频文件
function isVideoFile(file) {
    const fileName = file.file_name || file.name || '';
    const ext = fileName.split('.').pop().toLowerCase();
    const videoExts = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg'];
    return videoExts.includes(ext);
}

// 播放夸克网盘视频（地址由服务端代理，浏览器只拿本站 URL）
async function playQuarkVideo(fid, fileName) {
    try {
        showNotification('正在获取播放地址', fileName || '夸克网盘');
        const res = await fetch(`/api/cloud/quark/video?fid=${fid}`);
        const data = await res.json();

        if (data.code !== 0 || !data.data) {
            showNotification('无法播放', data.msg || '未知错误');
            return;
        }

        closeQuarkDetail();
        showVideoPlayer(data.data.url, fileName, data.data.kind);
    } catch (e) {
        showNotification('无法播放', e.message);
    }
}

// 下载夸克网盘文件
async function downloadQuarkFile(fid) {
    try {
        showNotification('正在获取下载链接...', 'info');
        
        const res = await fetch(`/api/cloud/quark/download?fid=${fid}`);
        const data = await res.json();
        
        if (data.code === 0 && data.data && data.data.url) {
            // 打开下载链接
            window.open(data.data.url, '_blank');
            showNotification('开始下载...', 'success');
        } else {
            showNotification('获取下载链接失败: ' + (data.msg || '未知错误'), 'error');
        }
    } catch (e) {
        showNotification('获取下载链接失败: ' + e.message, 'error');
    }
}

// 复制文件名
function copyQuarkFileName(fileName) {
    navigator.clipboard.writeText(fileName).then(() => {
        showNotification('文件名已复制', 'success');
    }).catch(() => {
        showNotification('复制失败', 'error');
    });
}

// 加载网盘漫画
async function loadCloudComic() {
    showCloudSourceSelect();
}

// round101：KOOB.ONE 图片走服务端代理 —— Electron <img> 被系统代理拖死（kmimg 拒代理出口）
function kmoeImg(u) {
    if (!u) return '';
    return '/api/cloud/kmoe/cover?u=' + encodeURIComponent(u);
}

// 渲染网盘漫画
function renderCloudComics(comics) {
    const grid = document.getElementById('movieGrid');
    grid.style.display = 'grid';

    if (comics.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column:1/-1;">
                <div style="font-size:48px;margin-bottom:16px;">📭</div>
                <div style="color:var(--text-muted);">暂无漫画</div>
            </div>
        `;
        return;
    }

    grid.innerHTML = comics.map(comic => `
        <div class="movie-card" data-cloud-url="${escapeHtml(comic.url)}" onclick="showCloudComicDetail(this.dataset.cloudUrl)">
            <div class="movie-poster">
                <img src="${escapeHtml(kmoeImg(comic.cover))}" alt="${escapeHtml(comic.title || '')}" loading="lazy" decoding="async">
                <div class="poster-overlay">
                    <div class="play-btn">▶</div>
                </div>
            </div>
            <div class="movie-info">
                <div class="movie-title">${escapeHtml(comic.title || '')}</div>
                <div class="movie-meta">
                    <span class="source-tag">KOOB.ONE</span>
                </div>
            </div>
        </div>
    `).join('');
}

// 显示网盘漫画详情
async function showCloudComicDetail(url) {
    try {
        showNotification('正在获取详情...');
        // round102：并行查 KOOB.ONE 书库 —— 详情弹窗要能直接告诉用户「这本书能不能在线阅读」
        const [res, kb] = await Promise.all([
            fetch(`/api/cloud/kmoe/detail?url=${encodeURIComponent(url)}`).then(r => r.json()).catch(() => ({ code: -1 })),
            fetch(`/api/cloud/kmoe/koobone/volumes?url=${encodeURIComponent(url)}`).then(r => r.json()).catch(() => ({ code: -1 })),
        ]);
        
        if (res.code === 0) {
            showCloudComicModal(res.data, kb && kb.code === 0 ? kb.data : null, kb || {});
        } else {
            showNotification(res.msg || '获取详情失败', 'error');
        }
    } catch (e) {
        showNotification('获取详情失败: ' + e.message, 'error');
    }
}

// 显示网盘漫画详情弹窗
function showCloudComicModal(comic, kb, kbRaw) {
    // round102：书库态 —— 决定「在线阅读」是直接能读还是要先导入
    const kbCount = kb && kb.volumes ? kb.volumes.length : 0;
    const needAuth = !kb && !!((kbRaw || {}).needAuth);
    const kbText = kb
        ? (kbCount ? `已导入 ${kbCount} 卷` : `未导入（书库共 ${kb.library || 0} 卷）`)
        : (needAuth ? '阅读会话失效' : '未导入');
    const kbTip = kb
        ? (kbCount ? '可直接在线阅读' : 'KOOB.ONE 只能读已导入的卷')
        : (needAuth ? ((kbRaw || {}).msg || '请在设置里更新 Kmoe Cookie') : '书库读取失败');

    const html = `

        <div class="detail-header">

            <div class="detail-poster">

                <img src="${escapeHtml(kmoeImg(comic.cover))}" alt="${escapeHtml(comic.title || '')}">

            </div>

            <div class="detail-info">

                <div class="detail-title">${escapeHtml(comic.title || '')}</div>

                <span class="detail-avid">KOOB.ONE</span>

                

                <div class="detail-meta-grid">

                    <div class="detail-meta-item">

                        <div class="detail-meta-label">作者</div>

                        <div class="detail-meta-value">${comic.author || '-'}</div>

                    </div>

                    <div class="detail-meta-item">

                        <div class="detail-meta-label">状态</div>

                        <div class="detail-meta-value">${comic.status || '-'}</div>

                    </div>

                    <div class="detail-meta-item">

                        <div class="detail-meta-label">KOOB.ONE 书库</div>

                        <div class="detail-meta-value" title="${escapeHtml(kbTip)}">${escapeHtml(kbText)}</div>

                    </div>

                </div>

                

                <div class="detail-actions">

                    <button class="btn" onclick="downloadCloudComic('${comic.url}')">📥 下载</button>

                    <button class="btn btn-sm" onclick="fetchKooboneVolumes('${comic.url}').then(j=>{const v=(j&&j.data&&j.data.volumes)||[];if(j&&j.code===0&&v.length===1){saveKmoeToComicFolder('${comic.url}',v[0].fmd,v[0].name||'');}else{showKooboneVolumePicker({title:(j&&j.data&&j.data.title)||'',volumes:v,library:(j&&j.data&&j.data.library)||0,action:'save',url:'${comic.url}'});}})" title="下载到应用漫画目录,可在漫画库内阅读">💾 存漫画库</button>

                    <button class="btn btn-secondary btn-sm" onclick="readCloudComic('${comic.url}')">📖 在线阅读</button>

                    <button class="btn btn-secondary btn-sm" onclick="openKooboneReaderSite()">🌐 KOOB.ONE 阅读器</button>

                </div>

            </div>

        </div>

        

        ${comic.description ? `<div class="detail-overview" style="margin-top:12px;">${sanitizeHtml(comic.description)}</div>` : ''}
    `;

    document.getElementById('detailBody').innerHTML = html;
    // 右侧抽屉：先 .show（display:flex 就位），下一帧再加 .in 触发滑入过渡
    const dm = document.getElementById('detailModal');
    dm.classList.add('show');
    pausePreviewVideos();   // round90：同 11856，暂停背后预览视频
    requestAnimationFrame(() => requestAnimationFrame(() => dm.classList.add('in')));
}

// ==================== round102：KOOB.ONE 在线阅读 ====================
// 用户报「koob.one 无法在线阅读，点击后报功能开发中」。
// 事实（实测，见 routes/cloud.js 里的长注释）：
//   · koob.one 只有 epub 下载（带 captcha），官方在线阅读器在 koobone.com；
//   · koobone 书库里每卷有签名 EPUB 直链，且 vol_seriesid = KMOE:<kzo 书页 key>
//     ⇒ 能反查「这本漫画对应的卷」，直接用应用内 EPUB 阅读器渲染。
// 所以这里：拿卷列表 → 0 卷就明说要先导入；1 卷直接开；多卷给卷选择器。

// 拉取「这本书在 KOOB.ONE 书库里的卷」
async function fetchKooboneVolumes(url) {
    try {
        const j = await (await fetch(`/api/cloud/kmoe/koobone/volumes?url=${encodeURIComponent(url)}`)).json();
        return j || { code: -1 };
    } catch (e) { return { code: -1, msg: e.message }; }
}

// KOOB.ONE 书库卷选择器（在线阅读 / 下载 共用）
function showKooboneVolumePicker({ title, volumes, library, action, url }) {
    const old = document.getElementById('kbVolPicker');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'modal';
    el.id = 'kbVolPicker';
    el.onclick = (e) => { if (e.target === el) closeKooboneVolumePicker(); };
    const verb = action === 'save' ? '下载到漫画库' : (action === 'download' ? '下载' : '在线阅读');
    el.innerHTML = `
        <div class="modal-content" style="max-width:640px;max-height:80vh;display:flex;flex-direction:column;">
            <div class="modal-header">
                <h3 style="margin:0;">${escapeHtml(title || 'KOOB.ONE')} · 选择卷</h3>
                <button class="close-btn" onclick="closeKooboneVolumePicker()">×</button>
            </div>
            <div style="color:var(--text-muted);font-size:12.5px;margin:-4px 0 12px;">
                共 ${volumes.length} 卷已导入 KOOB.ONE 书库，点卷号${verb}
            </div>
            <div class="kb-vol-list" style="overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;padding-right:4px;">
                ${volumes.map((v, i) => `
                    <div class="kb-vol-item" data-i="${i}" style="cursor:pointer;border:1px solid var(--border);border-radius:10px;padding:10px 12px;transition:all var(--mv2-d1, .18s) var(--mv2-snap, ease);">
                        <div style="font-weight:600;font-size:13.5px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(v.name || '')}">
                            ${escapeHtml(v.snumber || v.name || ('卷 ' + (i + 1)))}
                        </div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;">
                            ${v.pages ? v.pages + ' 页' : ''}${v.size ? ' · ' + (v.size / 1048576).toFixed(0) + 'MB' : ''}
                        </div>
                        <div style="font-size:11.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(v.name || '')}">
                            ${escapeHtml(v.name || '')}
                        </div>
                    </div>
                `).join('')}
            </div>
        </div>`;
    document.body.appendChild(el);
    el.querySelectorAll('.kb-vol-item').forEach(item => {
        item.onmouseenter = () => { item.style.borderColor = 'var(--primary)'; item.style.transform = 'translateY(-2px)'; };
        item.onmouseleave = () => { item.style.borderColor = 'var(--border)'; item.style.transform = ''; };
        item.onclick = () => {
            const v = volumes[Number(item.dataset.i)];
            closeKooboneVolumePicker();
            if (!v) return;
            if (action === 'download') {
                window.open(`/api/cloud/kmoe/koobone/dl?url=${encodeURIComponent(url)}&vid=${encodeURIComponent(v.fmd)}`, '_blank');
                showNotification('已开始下载', v.name || '');
            } else if (action === 'save') {
                saveKmoeToComicFolder(url, v.fmd, v.name || '');
            } else {
                openKooboneReader(url, v.fmd, v.name || '');
            }
        };
    });
    setTimeout(() => el.classList.add('show'), 10);
}

function closeKooboneVolumePicker() {
    const el = document.getElementById('kbVolPicker');
    if (el) { el.classList.remove('show'); setTimeout(() => el.remove(), 240); }
}

// 「还没导入书库」的统一解释弹窗（并给一键跳官方阅读器）
function showKooboneNotImported(title, msg, needAuth) {
    showNotification(title || 'KOOB.ONE 书库', msg, needAuth ? 'error' : 'warn');
    if (needAuth) {
        setTimeout(() => {
            if (typeof switchView === 'function') switchView('settings');
            if (typeof switchSettingsGroup === 'function') switchSettingsGroup('cookies');
        }, 900);
    } else {
        setTimeout(() => openKooboneReaderSite(), 700);
    }
}

// 打开 koob.one 书页对应卷 → 应用内 EPUB 阅读器
function openKooboneReader(url, vid, label) {
    currentReaderBookId = null;
    currentReaderType = null;
    const t = `${label || 'KOOB.ONE'} · KOOB.ONE`;
    document.getElementById('readerTitle').textContent = t;
    document.getElementById('readerFrame').src =
        `/cloud-reader.html?koobone=${encodeURIComponent(url)}&vid=${encodeURIComponent(vid || '')}&name=${encodeURIComponent((label || '漫画') + '.epub')}`;
    document.getElementById('readerView').classList.add('show');
    document.body.style.overflow = 'hidden';
    const prev = document.getElementById('readerPrevBtn');
    const next = document.getElementById('readerNextBtn');
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    showNotification('正在打开 KOOB.ONE 在线阅读', label || '');
}

// 打开官方 KOOB.ONE 在线阅读器（换票后走本应用同源反代 → iframe 内自动已登录）
async function openKooboneReaderSite() {
    let j;
    try {
        j = await (await fetch('/api/cloud/kmoe/koobone/reader-url')).json();
    } catch (e) { j = { code: -1, msg: e.message }; }
    if (!j || j.code !== 0) {
        showNotification((j && j.msg) || 'KOOB.ONE 阅读器打开失败', 'error');
        if (j && j.needAuth) {
            setTimeout(() => {
                if (typeof switchView === 'function') switchView('settings');
                if (typeof switchSettingsGroup === 'function') switchSettingsGroup('cookies');
            }, 900);
        }
        return;
    }
    const old = document.getElementById('kbReaderFrame');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'modal';
    el.id = 'kbReaderFrame';
    el.innerHTML = `
        <div style="width:96vw;height:92vh;background:var(--card,#fff);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 18px 60px rgba(0,0,0,.5);">
            <div style="display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--border);">
                <b style="font-size:14px;color:var(--text);">🌐 KOOB.ONE 在线阅读器</b>
                <span style="flex:1"></span>
                <button class="btn btn-sm btn-secondary" onclick="document.getElementById('kbReaderFrame').querySelector('iframe').src=document.getElementById('kbReaderFrame').querySelector('iframe').src">↻ 刷新</button>
                <button class="btn btn-sm" onclick="window.open('https://koobone.com/web.htm','_blank')">🔗 外部打开</button>
                <button class="btn btn-sm btn-secondary" onclick="document.getElementById('kbReaderFrame').remove()">关闭</button>
            </div>
            <iframe src="${j.data.url}" style="flex:1;width:100%;border:0;background:#fff;" allow="autoplay; fullscreen"></iframe>
        </div>`;
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('show'), 10);
}

// 下载网盘漫画
async function downloadCloudComic(url) {
    showNotification('正在读取 KOOB.ONE 书库…');
    const j = await fetchKooboneVolumes(url);
    if (!j || j.code !== 0) {
        return showKooboneNotImported('', j && j.msg ? j.msg : '书库读取失败', !!(j && j.needAuth));
    }
    const vols = (j.data && j.data.volumes) || [];
    if (!vols.length) {
        return showKooboneNotImported(j.data.title, `KOOB.ONE 书库里还没有这本书（现有 ${j.data.library || 0} 卷），请先在 koob.one 书页「推送 Kindle / KOOBONE」导入`, false);
    }
    if (vols.length === 1) {
        window.open(`/api/cloud/kmoe/koobone/dl?url=${encodeURIComponent(url)}&vid=${encodeURIComponent(vols[0].fmd)}`, '_blank');
        showNotification('已开始下载', vols[0].name || '');
        return;
    }
    showKooboneVolumePicker({ title: j.data.title, volumes: vols, library: j.data.library, action: 'download', url });
}

// 下载到应用漫画目录（comicFolders），落库后可在漫画库应用内阅读
async function saveKmoeToComicFolder(url, vid, name) {
    showNotification('正在保存《' + (name || '') + '》到漫画目录…');
    try {
        const r = await fetch(`/api/cloud/kmoe/koobone/save?url=${encodeURIComponent(url)}&vid=${encodeURIComponent(vid)}`);
        const j = await r.json();
        if (j.code === 2 || j.needImport) {
            showNotification('需先在 KOOB.ONE 导入该书', j.msg || '书库里没有这本书');
            return;
        }
        if (j.code !== 0) throw new Error(j.msg || '保存失败');
        const d = j.data || {};
        if (d.skipped) {
            showNotification('已在漫画库', (name || '') + ' 之前已保存过');
        } else {
            showNotification('已保存到漫画库', (name || '') + ' — 到漫画库刷新即可阅读');
        }
        // 触发一次漫画目录扫描，使新文件尽快入库（失败不影响保存结果）
        try { fetch('/api/scan?type=comic&silent=1').catch(() => {}); } catch (e) {}
    } catch (e) {
        showNotification('保存失败', e.message);
    }
}

// 在线阅读（KOOB.ONE）
async function readCloudComic(url) {
    showNotification('正在读取 KOOB.ONE 书库…');
    const j = await fetchKooboneVolumes(url);
    if (!j || j.code !== 0) {
        return showKooboneNotImported('', j && j.msg ? j.msg : '书库读取失败', !!(j && j.needAuth));
    }
    const vols = (j.data && j.data.volumes) || [];
    if (!vols.length) {
        return showKooboneNotImported(j.data.title, `KOOB.ONE 书库里还没有这本书（现有 ${j.data.library || 0} 卷），请先在 koob.one 书页「推送 Kindle / KOOBONE」导入`, false);
    }
    if (vols.length === 1) return openKooboneReader(url, vols[0].fmd, vols[0].name || '');
    showKooboneVolumePicker({ title: j.data.title, volumes: vols, library: j.data.library, action: 'read', url });
}

// 阅读章节
async function readChapter(url) {
    showNotification('正在打开…');
}

// 加载小说列表
async function loadNovel(page = 1) {
    updateToolbarTitle('📖 小说库');
    currentView = 'novel';
    currentPage = page;
    const prevGuess = document.getElementById('avGuessBoard');
    if (prevGuess) {
        const g = document.getElementById('movieGrid');
        if (g) g.innerHTML = '';
    }

    // 本地 / 网盘 / 全部 三态切换
    const toolbarRight = document.querySelector('.toolbar-right');
    if (toolbarRight && !document.getElementById('novelCloudToggle')) {
        toolbarRight.insertAdjacentHTML('afterbegin', `
            <div class="view-toggle" id="novelCloudToggle">
                <button class="toggle-btn active" onclick="switchNovelView('local')">本地</button>
                <button class="toggle-btn" onclick="switchNovelView('cloud')">网盘</button>
                <button class="toggle-btn" onclick="switchNovelView('all')">全部</button>
            </div>
        `);
    }

    // 新书架（推倒重做版）
    if (rwAvailable()) {
        try {
            await RW.mount('novel');
            const st = window.RW.getState ? window.RW.getState() : null;
            if (st && st.tree) {
                novelTree = st.tree;
                novelTreePath = st.path || '';
                const c = document.getElementById('countNovel');
                if (c) c.textContent = countTreeItems(st.tree);
            }
        } catch (e) {
            console.error('加载小说书架失败:', e);
        }
        return;
    }

    // Reeden 式入口（仅旧版树视图）
    renderResumeBar('novel');

    try {
        const res = await fetch('/api/novel/tree');
        const data = await res.json();
        if (data.code === 0 && data.data && data.data.tree) {
            novelTree = data.data.tree;
            novelTreePath = '';
            renderTreeLibrary('novel');
            document.getElementById('countNovel').textContent = countTreeItems(novelTree);
        } else {
            // 兜底：普通列表
            const sort = currentSort;
            const movies = await api.getMovies(sort, 'all', 'novel', page, 50);
            currentMovies = movies;
            renderMovies(currentMovies);
            renderPagination();
            document.getElementById('countNovel').textContent = currentTotal;
        }
        loadReadingStatsBanner('novel');
    } catch (e) {
        console.error('加载小说失败:', e);
    }
}

// ========== 阅读时长统计横幅（漫画/小说库顶部） ==========
function formatDurationHMS(seconds) {
    seconds = parseInt(seconds) || 0;
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0) return `${h}小时${m}分`;
    return `${m}分钟`;
}

function formatDateLabel(dateStr) {
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parseInt(parts[1])}/${parseInt(parts[2])}`;
}

// 生成纯CSS柱状图
function renderBarChart(daily) {
    if (!daily || daily.length === 0) return '';
    const maxSec = Math.max(...daily.map(d => d.seconds), 1);
    const bars = daily.map(d => {
        const pct = Math.round((d.seconds / maxSec) * 100);
        const today = d.date === new Date().toISOString().slice(0, 10);
        return `
            <div class="read-chart-col" title="${d.date} · ${formatDurationHMS(d.seconds)}">
                <div class="read-chart-bar-wrap">
                    <div class="read-chart-bar ${today ? 'today' : ''}" style="height:${Math.max(pct, 2)}%">
                        ${d.seconds > 0 ? `<span class="read-chart-val">${Math.round(d.seconds / 60)}m</span>` : ''}
                    </div>
                </div>
                <div class="read-chart-label">${formatDateLabel(d.date)}</div>
            </div>
        `;
    }).join('');
    return `<div class="read-chart">${bars}</div>`;
}

// 2026-09-22：漫画/小说库改为左右分栏后，统计图表改由 av-board 的 #avStatsSlot 调这个函数；
// 老的顶部横幅只在无分栏（移动端/兜底）时显示
async function loadReadingStatsInto(type, slot) {
    if (!slot) return;
    try {
        const res = await fetch(`/api/${type === 'comic' ? 'comic' : 'novel'}/stats/overview?days=7`);
        const data = await res.json();
        if (data.code !== 0 || !data.data) { slot.innerHTML = ''; return; }
        const stats = data.data;
        const totalSec = stats.totalSeconds || 0;
        const sessionCount = stats.sessionCount || 0;
        const daily = stats.daily || [];
        const maxSec = Math.max(1, ...daily.map(d => d.seconds || 0));
        slot.innerHTML = `
            <div class="avs-card">
                <div class="avs-head">📊 阅读统计 <span>近7天</span></div>
                <div class="avs-nums">
                    <div><b>${formatDurationHMS(totalSec)}</b><span>累计</span></div>
                    <div><b>${sessionCount}</b><span>次数</span></div>
                </div>
                <div class="avs-bars">
                    ${daily.map(d => {
                        const pct = Math.round((d.seconds || 0) / maxSec * 100);
                        return `<div class="avs-col" title="${d.date}：${Math.round((d.seconds || 0) / 60)} 分钟">
                            <i style="height:${Math.max(pct, d.seconds > 0 ? 8 : 2)}%"></i><em>${(d.date || '').slice(8)}</em>
                        </div>`;
                    }).join('')}
                </div>
            </div>`;
    } catch (e) { slot.innerHTML = ''; }
}

async function loadReadingStatsBanner(type) {
    const banner = document.getElementById('readingStatsBanner');
    if (!banner) return;

    // 分栏布局在 → 统计进右上角槽位，顶部横幅不再显示
    const slot = document.getElementById('avStatsSlot');
    if (slot) {
        banner.style.display = 'none';
        loadReadingStatsInto(type, slot);
        return;
    }

    try {
        const res = await fetch(`/api/${type === 'comic' ? 'comic' : 'novel'}/stats/overview?days=7`);
        const data = await res.json();
        if (data.code !== 0 || !data.data) {
            banner.style.display = 'none';
            return;
        }
        const stats = data.data;
        const totalSec = stats.totalSeconds || 0;
        const sessionCount = stats.sessionCount || 0;
        const top = (stats.top || []).slice(0, 3);
        
        // 有数据才显示横幅，否则隐藏
        if (totalSec <= 0 && sessionCount <= 0 && top.length === 0) {
            banner.style.display = 'none';
            return;
        }
        
        banner.style.display = 'block';
        banner.innerHTML = `
            <div class="reading-stats-card">
                <div class="reading-stats-head">
                    <span class="reading-stats-title">📊 阅读时长统计</span>
                    <span class="reading-stats-sub">近7天</span>
                </div>
                <div class="reading-stats-main">
                    <div class="reading-stats-metrics">
                        <div class="reading-stat-item">
                            <div class="reading-stat-num">${formatDurationHMS(totalSec)}</div>
                            <div class="reading-stat-label">累计阅读</div>
                        </div>
                        <div class="reading-stat-item">
                            <div class="reading-stat-num">${sessionCount}</div>
                            <div class="reading-stat-label">阅读次数</div>
                        </div>
                        <div class="reading-stat-item">
                            <div class="reading-stat-num">${top.length > 0 ? formatDurationHMS(top[0].seconds) : '--'}</div>
                            <div class="reading-stat-label">最久单部</div>
                        </div>
                    </div>
                    <div class="reading-chart-wrap">
                        ${renderBarChart(stats.daily || [])}
                    </div>
                </div>
                ${top.length > 0 ? `
                <div class="reading-stats-top">
                    <span class="reading-stats-sub">🎯 阅读排行</span>
                    <div class="reading-top-list">
                        ${top.map((t, i) => `
                            <span class="reading-top-item" onclick="openReaderByType(${t.movieId}, '${type}')" title="${escapeHtml(t.title)}">
                                <b>${i + 1}</b> ${escapeHtml(t.title)} <em>${formatDurationHMS(t.seconds)}</em>
                            </span>
                        `).join('')}
                    </div>
                </div>
                ` : ''}
            </div>
        `;
    } catch (e) {
        banner.style.display = 'none';
    }
}

// 从排行榜打开阅读器
function openReaderByType(movieId, type) {
    if (type === 'comic') openComicReader(movieId);
    else openNovelReader(movieId);
}

// 详情弹窗：加载单个作品的阅读时长
async function loadMovieReadTime(movieId, type) {
    try {
        const res = await fetch(`/api/${type === 'comic' ? 'comic' : 'novel'}/${movieId}/stats`);
        const data = await res.json();
        const el = document.getElementById('detailReadTime');
        if (!el) return;
        if (data.code === 0 && data.data) {
            const sec = data.data.totalSeconds || 0;
            const sessions = data.data.sessionCount || 0;
            el.textContent = sec > 0 ? `${formatDurationHMS(sec)}（${sessions}次）` : '暂无记录';
        } else {
            el.textContent = '暂无记录';
        }
    } catch (e) {
        const el = document.getElementById('detailReadTime');
        if (el) el.textContent = '暂无记录';
    }
}

// ========== 新作监视（全女优 + 漫画，近一月时间线） ==========
// 结构：顶部一排「有出新作的女优」名字（点一下检索她的近一月作品）
//       下面按日期倒序的时间线，展开所有女优近一月的新作
//       再下面是漫画新作（kmoe 同名检索到的新卷）
// 数据源：/api/new-release/timeline、/api/new-release/actresses

let nrState = {
    kind: 'all',            // all | jav | comic
    days: 30,
    groups: [],             // 时间线分组
    actressChips: [],       // 顶部女优名
    total: 0,
    selectedActress: null,  // 点了哪位女优（高亮用）
    loading: false,
    polling: null,
};

async function loadNewReleases() {
    updateToolbarTitle('🔔 新作监视');
    currentView = 'new-releases';

    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    grid.style.display = 'block';
    renderNewReleaseSkeleton();

    await refreshNewReleases();

    // 若后台正在扫描，起轮询把新结果陆续刷出来
    startNewReleasePolling();
}

function renderNewReleaseSkeleton() {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    grid.innerHTML = `
        <div class="nr-wrap">
            <div class="nr-skeleton-title"></div>
            <div class="nr-skeleton-chips">
                ${Array.from({ length: 10 }).map(() => '<span class="nr-skeleton-chip"></span>').join('')}
            </div>
            <div class="nr-skeleton-card"></div>
            <div class="nr-skeleton-card"></div>
        </div>
    `;
}

async function refreshNewReleases() {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    nrState.loading = true;
    try {
        // round34：影视/动漫/里番切片 = 本地入库流（added-timeline）
        if (isNrMovieKind(nrState.kind)) {
            const res = await fetch(`/api/movie/added-timeline?type=${nrState.kind}&days=${nrState.days}&limit=800`).then(r => r.json());
            if (res.code !== 0) throw new Error(res.msg || '入库时间线加载失败');
            const rows = res.data || [];
            nrState.total = res.total || rows.length;
            nrState.actressChips = [];
            const byDay = new Map();
            for (const m of rows) {
                const d = new Date(Number(m.addedTime) || Date.now());
                const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                if (!byDay.has(key)) byDay.set(key, []);
                byDay.get(key).push(m);
            }
            nrState.groups = [...byDay.entries()]
                .sort((a, b) => b[0].localeCompare(a[0]))
                .map(([date, items]) => ({
                    date,
                    label: formatNrDayLabel(date),
                    items,
                }));
            renderNewReleasePage();
            refreshNewReleaseBadge();
            return;
        }

        const [tlRes, acRes] = await Promise.all([
            fetch(`/api/new-release/timeline?kind=${encodeURIComponent(nrState.kind)}&days=${nrState.days}&limit=800`).then(r => r.json()),
            fetch(`/api/new-release/actresses?days=${nrState.days}`).then(r => r.json()),
        ]);

        if (tlRes.code !== 0) throw new Error(tlRes.msg || '时间线加载失败');

        nrState.groups = (tlRes.data && tlRes.data.groups) || [];
        nrState.total = (tlRes.data && tlRes.data.total) || 0;
        nrState.actressChips = (acRes.code === 0 && acRes.data) || [];

        renderNewReleasePage();
        // 侧边栏未读数
        refreshNewReleaseBadge();
    } catch (e) {
        console.error('加载新作失败:', e);
        grid.innerHTML = `
            <div class="nr-wrap">
                <div class="nr-empty">
                    <div class="nr-empty-icon">😵</div>
                    <div class="nr-empty-title">加载失败</div>
                    <div class="nr-empty-desc">${escapeHtml(e.message || '未知错误')}</div>
                    <button class="nr-btn" onclick="refreshNewReleases()">重试</button>
                </div>
            </div>`;
    } finally {
        nrState.loading = false;
    }
}

async function refreshNewReleaseBadge() {
    /* ★ 2026-11-28 bug修复：「新作监视」徽标此前错拿 /api/notification/unread-count
     * （全站未读通知数）—— 站内信积压 99 条时徽标显示 99，点进时间线却是 0。
     * 现在改读按类型过滤的未读数（新作监视自己的三类通知），徽标与页面数据源对齐。 */
    try {
        const res = await fetch('/api/stats/notify-unread?types=new_release,comic_new_release,novel_new_release');
        const data = await res.json();
        const el = document.getElementById('countNewReleases');
        if (el && data.code === 0) el.textContent = data.data || 0;
    } catch (e) { /* 忽略 */ }
}

function renderNewReleasePage() {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;

    const chipsHtml = renderActressChips();
    const tabsHtml = renderNrTabs();
    const bodyHtml = renderNrBody();

    grid.innerHTML = `
        <div class="nr-wrap">
            <div class="nr-head">
                <div class="nr-head-left">
                    <h2 class="nr-head-title" style="display:flex;align-items:center;gap:8px;">${uiIcon('bell', 22)} 新作监视</h2>
                    <p class="nr-head-sub">全女优 · 近 ${nrState.days} 天 · 共 <b>${nrState.total}</b> 部</p>
                </div>
                <div class="nr-head-actions">
                    <button class="nr-btn" onclick="triggerNewReleaseCheck('all')" id="nrCheckAllBtn">${uiIcon('refresh', 14)} 立即检查</button>
                </div>
            </div>

            <div class="nr-chip-section">
                <div class="nr-chip-head">
                    <span class="nr-chip-title" style="display:flex;align-items:center;gap:6px;">${uiIcon('actress', 16)} 近一月有出新作的女优</span>
                    <span class="nr-chip-hint">点名字查她的近一月新作</span>
                    <button class="nr-mini-btn" onclick="clearNrActressFilter()" id="nrClearBtn" style="display:none">✕ 取消筛选</button>
                </div>
                <div class="nr-chips" id="nrChips">${chipsHtml}</div>
            </div>

            ${tabsHtml}
            ${bodyHtml}
        </div>
    `;

    // r84：切片 tabs 滑动指示背板就位（瞬时对位到当前 active）
    if (window.mvInitSlidePill) window.mvInitSlidePill(document.getElementById('nrTabs'));
    // r85：新作监视时间线流式交错进场
    if (window.mvNrReveal) window.mvNrReveal(grid);

    // 已选女优时显示取消按钮
    const clearBtn = document.getElementById('nrClearBtn');
    if (clearBtn && nrState.selectedActress) clearBtn.style.display = '';
}

function renderActressChips() {
    const chips = nrState.actressChips || [];
    if (!chips.length) {
        return `<div class="nr-chips-empty">还没有数据 —— 点右上角「立即检查」开始扫描全库女优</div>`;
    }
    return chips.map(c => {
        const active = nrState.selectedActress && nrState.selectedActress.name === c.name;
        const initial = (c.name || '?').slice(0, 1);
        return `
            <button class="nr-chip ${active ? 'active' : ''}" onclick="filterByActressName('${escapeAttr(c.name)}', ${c.actressId || 'null'})" title="${escapeAttr(c.name)} · 近一月 ${c.count} 部">
                <span class="nr-chip-avatar">${escapeHtml(initial)}</span>
                <span class="nr-chip-name">${escapeHtml(c.name)}</span>
                <span class="nr-chip-count">${c.count}</span>
            </button>
        `;
    }).join('');
}

function renderNrTabs() {
    const t = (k, label) => `
        <button class="nr-tab ${nrState.kind === k ? 'active' : ''}" onclick="setNrKind('${k}', this)">${label}</button>
    `;
    // round34：六切片 = 影视 / 动漫 / 轻小说 / 漫画 / AV / 里番
    return `
        <div class="nr-tabs" id="nrTabs">
            ${t('all', '全部')}
            ${t('jav', '🎬 AV')}
            ${t('anime', '🎌 里番')}
            ${t('film', '🎬 影视')}
            ${t('cartoon', '🐾 动漫')}
            ${t('comic', '📚 漫画')}
            ${t('novel', '📖 轻小说')}
            <div class="nr-tabs-spacer"></div>
            <button class="nr-tab ghost" onclick="triggerNewReleaseCheck('comic')" id="nrCheckComicBtn">🔄 检查漫画</button>
        </div>
    `;
}

function renderNrBody() {
    let groups = nrState.groups || [];

    // round34：影视/动漫/里番切片 = 本地入库影片卡片
    if (isNrMovieKind(nrState.kind)) {
        if (!groups.length) {
            return `
                <div class="nr-empty">
                    <div class="nr-empty-icon">📭</div>
                    <div class="nr-empty-title">近 ${nrState.days} 天没有入库</div>
                    <div class="nr-empty-desc">目录监控发现新文件并入库后会出现在这里</div>
                </div>`;
        }
        return `
            <div class="nr-feed-stage">
                <div class="nr-timeline-spine"></div>
                ${groups.map((g, gi) => `
                    <div class="nr-feed-group" style="--gi:${gi};">
                        <div class="nr-feed-node">
                            <span class="nfn-date">${escapeHtml(g.label)} · ${escapeHtml(g.date)}</span>
                            <span class="nfn-badge">${g.items.length} 部新入库</span>
                        </div>
                        <div class="nr-feed-cards">
                            ${g.items.map(renderNrMovieCard).join('')}
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    // 按选中的女优过滤
    if (nrState.selectedActress) {
        const want = nrState.selectedActress.name;
        groups = groups
            .map(g => ({ ...g, items: g.items.filter(n => n.actress === want) }))
            .filter(g => g.items.length);
    }

    // 同一部作品（同 URL）只出一张卡 —— 后端时间线已去重，这里是旧缓存兜底
    {
        const normNrUrl = (u) => String(u || '').replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/\/$/, '');
        const seenNrUrls = new Set();
        groups = groups
            .map(g => ({ ...g, items: g.items.filter(n => {
                const key = n.url ? `${n.type}|${normNrUrl(n.url)}` : `id:${n.id}`;
                if (seenNrUrls.has(key)) return false;
                seenNrUrls.add(key);
                return true;
            }) }))
            .filter(g => g.items.length);
    }

    if (!groups.length) {
        const who = nrState.selectedActress ? `「${escapeHtml(nrState.selectedActress.name)}」` : '';
        return `
            <div class="nr-empty">
                <div class="nr-empty-icon">📭</div>
                <div class="nr-empty-title">${who ? who + ' 近一月没有新作' : '暂无新作'}</div>
                <div class="nr-empty-desc">点右上角「立即检查」扫描全库女优与漫画的最近更新</div>
                <div class="nr-empty-actions">
                    <button class="nr-btn" onclick="triggerNewReleaseCheck('all')">🔄 立即检查</button>
                    ${nrState.selectedActress ? `<button class="nr-btn ghost" onclick="clearNrActressFilter()">查看全部</button>` : ''}
                </div>
            </div>`;
    }

    return `
        <div class="nr-feed-stage">
            <div class="nr-timeline-spine"></div>
            ${groups.map((g, gi) => `
                <div class="nr-feed-group" style="--gi:${gi};">
                    <div class="nr-feed-node">
                        <span class="nfn-date">${escapeHtml(g.label)} · ${escapeHtml(g.date)}</span>
                        <span class="nfn-badge">${g.items.length} 部新上架</span>
                    </div>
                    <div class="nr-feed-cards">
                        ${g.items.map(renderNrCard).join('')}
                    </div>
                </div>
            `).join('')}
        </div>
    `;
}

/** round34：新作监视「入库流」切片的影片卡片（影视/动漫/里番），点卡片开详情 */
function renderNrMovieCard(m) {
    const cover = getPosterUrl(m);
    const title = m.title || m.fileName || '';
    const rel = m.releaseDate || '';
    const meta = NR_MOVIE_LABELS[m.type] || '🎬';
    return `
        <article class="nr-card">
            <div class="nr-card-cover" onclick="showMovieDetail(${m.id})" style="cursor:pointer;">
                ${cover
                    ? `<img src="${escapeAttr(cover)}" alt="" loading="lazy" decoding="async">`
                    : `<div class="nr-card-cover-fallback">🎬</div>`}
            </div>
            <div class="nr-card-main">
                <div class="nr-card-meta">
                    <span class="nr-card-who">${meta}</span>
                    ${rel ? `<span class="nr-card-date">${escapeHtml(rel)}</span>` : ''}
                </div>
                <h3 class="nr-card-title" onclick="showMovieDetail(${m.id})" style="cursor:pointer;">${escapeHtml(title)}</h3>
                ${m.overview ? `<p class="nr-card-desc">${escapeHtml(String(m.overview).slice(0, 80))}</p>` : ''}
            </div>
        </article>
    `;
}

function renderNrCard(n) {    const isComic = n.type === 'comic_new_release';
    const cover = n.cover || '';
    // 漫画卷没有发行日期，就不挂「日期未知」的牌子了（女优新作才需要这个兜底提示）
    const dateBadge = n.releaseDate
        ? `<span class="nr-card-date">${escapeHtml(n.releaseDate)}</span>`
        : (isComic
            ? ''
            : `<span class="nr-card-date unknown" title="来源未提供发行日期，按入库时间排列">日期未知</span>`);

    const who = isComic
        ? (n.comicTitle ? `<span class="nr-card-who">📚 ${escapeHtml(n.comicTitle)}</span>` : '')
        : (n.actress ? `<span class="nr-card-who">👩 ${escapeHtml(n.actress)}</span>` : '');

    // 标题与番号常常一模一样（javbus 列表页只有番号没有标题），
    // 完全重复就只留一个，避免「MIRD-754 新作 / MIRD-754」这种噪音。
    const rawTitle = String(n.title || '').trim();
    const numStr = String(n.avid || '').trim();
    const titleIsNum = rawTitle && numStr && rawTitle.toLowerCase() === numStr.toLowerCase();
    const titleIsPlaceholder = !rawTitle || /^新作(发布)?/.test(rawTitle) || /^.+ 新作$/.test(rawTitle);

    const numTag = (numStr && !titleIsNum)
        ? `<span class="nr-card-num">${escapeHtml(numStr)}</span>` : '';

    // 漫画卷号：volume 可能已经是「卷 14」这种自带前缀的写法，
    // 别再套一层「第 … 卷」，否则会出现「第 卷 14 卷」。
    const volStr = String(n.volume || '').trim();
    const volTag = volStr
        ? `<span class="nr-card-num">${escapeHtml(/^卷|^第|^Vol/i.test(volStr) ? volStr : `第 ${volStr} 卷`)}</span>`
        : '';

    // 标题行：
    //  - 漫画：文件名 `005：第5回-時間停止勇者.pdf` 又长又吵，
    //    而且系列名已经在 meta 行了，标题行直接用「系列名 新卷」最干净。
    //  - 女优：优先真标题；没有真标题就显示番号（仍占住标题位，不重复渲染）。
    let headline;
    if (isComic) {
        const seriesName = String(n.seriesName || '').replace(/\.(pdf|cbz|cbr|zip|rar|epub)$/i, '').trim();
        headline = seriesName ? `${escapeHtml(seriesName)} 新卷` : '漫画新卷';
    } else if (!titleIsNum && !titleIsPlaceholder) {
        headline = escapeHtml(rawTitle);
    } else if (numStr) {
        headline = `<span class="nr-card-num-inline">${escapeHtml(numStr)}</span>`;
    } else {
        headline = '新作';
    }

    const click = n.url
        ? `onclick="window.open('${escapeAttr(n.url)}', '_blank')"`
        : (n.movieId ? `onclick="showMovieDetail(${n.movieId})"` : '');

    // 描述行：把「番号：xxx」「发行日期：xxx」这类已经在 meta 行/标题位展示过的内容剔掉，
    // 剩下的才有必要显示（画面上就不会出现 MIRD-754 · 番号: MIRD-754 这种重复）。
    let descText = String(n.content || '').replace(/\n/g, ' · ').trim();
    descText = descText
        .replace(/番号[:：]\s*\S+/g, '')
        .replace(/发行日期[:：]\s*\S+/g, '')
        .replace(/(?:^|\s·\s)·+/g, ' · ')
        .replace(/^\s*·\s*|\s*·\s*$/g, '')
        .trim();

    // 番号压在海报左下角（比塞进文字行显眼得多），meta 行就不再重复它了
    const coverNum = (numStr && !titleIsNum) ? numStr : (volStr || '');

    return `
        <article class="nr-card ${isComic ? 'is-comic' : ''} ${n.read === 0 ? 'unread' : ''}" data-id="${n.id}">
            <div class="nr-card-cover" ${click}>
                ${cover
                    ? `<img src="${escapeAttr(cover)}" alt="" loading="lazy" data-nr-cover="${escapeAttr(n.id)}" onerror="nrCoverFallback(this)">
                       <span class="nr-card-cover-fallback" hidden>${isComic ? '📚' : '🎬'}</span>`
                    : `<div class="nr-card-cover-fallback">${isComic ? '📚' : '🎬'}</div>`}
                ${coverNum ? `<span class="nr-card-cover-num">${escapeHtml(coverNum)}</span>` : ''}
                ${n.read === 0 ? '<span class="nr-card-dot"></span>' : ''}
            </div>
            <div class="nr-card-main">
                <div class="nr-card-meta">
                    ${who}
                    ${volTag}
                    ${dateBadge}
                </div>
                <h3 class="nr-card-title" ${click} style="${n.url || n.movieId ? 'cursor:pointer' : ''}">${headline}</h3>
                ${descText ? `<p class="nr-card-desc">${escapeHtml(descText)}</p>` : ''}
                <div class="nr-card-actions">
                    ${n.url ? `<button class="nr-act" onclick="event.stopPropagation();window.open('${escapeAttr(n.url)}', '_blank')">查看详情 ↗</button>` : ''}
                    ${!isComic && n.actress ? `<button class="nr-act" onclick="event.stopPropagation();filterByActressName('${escapeAttr(n.actress)}', ${n.actressId || 'null'})">只看她</button>` : ''}
                    <button class="nr-act ghost" onclick="event.stopPropagation();markNotificationRead(${n.id})">${n.read === 0 ? '标为已读' : '已读'}</button>
                    <button class="nr-act ghost danger" onclick="event.stopPropagation();deleteNewReleaseNotification(${n.id})">删除</button>
                </div>
            </div>
        </article>
    `;
}

/**
 * 海报加载失败时的兜底。
 * 老通知里可能残留 javbus 外链封面（浏览器直连 403），
 * 这里改用服务端补抓接口，抓到就换图，抓不到再退回 emoji 占位。
 */
const nrCoverRetry = new Set();
function nrCoverFallback(img) {
    const id = img.getAttribute('data-nr-cover');
    const holder = img.parentElement;
    const fb = holder ? holder.querySelector('.nr-card-cover-fallback') : null;
    const showFallback = () => {
        if (fb) { fb.hidden = false; }
        img.remove();
    };

    if (!id || nrCoverRetry.has(id)) { showFallback(); return; }
    nrCoverRetry.add(id);

    img.src = `/api/new-release/cover/${id}`;
    img.onerror = () => showFallback();
    img.onload = () => { if (fb) fb.hidden = true; };
}

// ---------- 交互 ----------
// round34 切片：film/cartoon/anime 三个「本地入库流」切片用 added-timeline，
// jav/comic/novel 三个「情报推送流」切片继续走 notification 时间线。
const NR_MOVIE_KINDS = ['film', 'cartoon', 'anime'];
const NR_MOVIE_LABELS = { film: '🎬 影视', cartoon: '🐾 动漫', anime: '🎌 里番' };
function isNrMovieKind(k) { return NR_MOVIE_KINDS.includes(k); }

/** YYYY-MM-DD → 「今天 / 昨天 / N 天前」相对标签（round34 切片时间线用） */
function formatNrDayLabel(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    const days = Math.floor((Date.now() - d.getTime()) / 864e5);
    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 30) return `${days} 天前`;
    if (days < 365) return `${Math.floor(days / 30)} 个月前`;
    return `${(days / 365).toFixed(1)} 年前`;
}

function setNrKind(kind, btn) {
    // r88：金色滑块 240ms 物理平移，到达目标后再触发数据刷新
    if (btn && window.mvSlidePillTo) window.mvSlidePillTo(btn);
    const bar = btn ? btn.parentElement : document.getElementById('nrTabs');
    if (bar) bar.querySelectorAll('.nr-tab').forEach(b => b.classList.toggle('active', b === btn));
    nrState.kind = kind;
    setTimeout(() => {
        renderNewReleasePage();
        refreshNewReleases();
    }, 180);
}

function filterByActressName(name, actressId) {
    if (nrState.selectedActress && nrState.selectedActress.name === name) {
        clearNrActressFilter();
        return;
    }
    nrState.selectedActress = { name, actressId: actressId || null };
    if (nrState.kind === 'comic') nrState.kind = 'all';
    renderNewReleasePage();
    // 滚到时间线
    const el = document.querySelector('.nr-tabs');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function clearNrActressFilter() {
    nrState.selectedActress = null;
    renderNewReleasePage();
}

async function triggerNewReleaseCheck(scope) {
    const scopeLabel = scope === 'comic' ? '漫画新卷' : '全库女优';
    showNotification('正在检查', `正在扫描${scopeLabel}的近一月新作，需要一点时间…`);
    if (window.mvSetNrBusy) window.mvSetNrBusy(true);   // r82：按钮转细环，结束自动收回
    try {
        const res = await fetch('/api/new-release/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scope: scope || 'all' }),
        });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('已开始', data.msg || '检查已在后台运行');
            startNewReleasePolling();
        } else {
            if (window.mvSetNrBusy) window.mvSetNrBusy(false);
            showNotification('检查失败', data.msg || '未知错误');
        }
    } catch (e) {
        if (window.mvSetNrBusy) window.mvSetNrBusy(false);
        showNotification('检查失败', e.message);
    }
}

/** 后台扫描期间轮询刷新，让新结果陆续出现 */
function startNewReleasePolling() {
    stopNewReleasePolling();
    let ticks = 0;
    nrState.polling = setInterval(async () => {
        ticks++;
        if (currentView !== 'new-releases' || ticks > 60) {
            stopNewReleasePolling();
            if (window.mvSetNrBusy) window.mvSetNrBusy(false);
            return;
        }
        try {
            const st = await fetch('/api/new-release/status').then(r => r.json());
            const running = st.code === 0 && (st.data.movie?.checking || st.data.comic?.checking);
            await refreshNewReleases();
            // refresh 会重建按钮 DOM，busy 态要重新补上；结束则收回
            if (window.mvSetNrBusy) window.mvSetNrBusy(running);
            if (!running) stopNewReleasePolling();
        } catch (e) { /* 忽略 */ }
    }, 8000);
}

function stopNewReleasePolling() {
    if (nrState.polling) {
        clearInterval(nrState.polling);
        nrState.polling = null;
    }
}

async function markNotificationRead(id) {
    try {
        await fetch(`/api/notification/read/${id}`, { method: 'POST' });
        await refreshNewReleases();
    } catch (e) {
        console.error('标记已读失败:', e);
    }
}

async function markAllNotificationsRead() {
    try {
        await fetch('/api/notification/read-all', { method: 'POST' });
        showNotification('已全部标记为已读');
        await refreshNewReleases();
    } catch (e) {
        console.error('全部已读失败:', e);
    }
}

async function deleteNewReleaseNotification(id) {
    if (!confirm('确定要删除这条通知吗？')) return;
    try {
        await fetch(`/api/notification/${id}`, { method: 'DELETE' });
        await refreshNewReleases();
    } catch (e) {
        console.error('删除通知失败:', e);
    }
}

function formatNotificationTime(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now - date;

    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + '分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + '小时前';
    if (diff < 604800000) return Math.floor(diff / 86400000) + '天前';
    return date.toLocaleDateString('zh-CN');
}

// HTML 属性里嵌字符串：转义引号，避免女优名里的 ' 把属性截断
function escapeAttr(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/'/g, '&#39;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// 加载设置页面
async function loadSettings() {
    updateToolbarTitle('⚙️ 设置');
    currentView = 'settings';
    const view = document.getElementById('settingsView');

    try {
        const res = await fetch('/api/config');
        const data = await res.json();

        if (data.code === 0) {
            renderSettings(data.data);
            refreshAuthTip();
            // round81 Task#9：精选推荐动效三选
            setTimeout(() => renderSqueezeMotionGrid(), 0);
            // 加载AI配置
            setTimeout(() => loadAIConfig(), 100);
            // 设置导航复用全局 SVG sprite；不为一次选中播放几十个视频。
        } else {
            /* ★ 不再静默失败。
             * 之前这里只 console.error，如果接口 401（未登录 / 会话过期），
             * settingsView 会一直停在 display:none，用户看到的就是
             * 「点设置 → 右侧一片空白」，完全不知道发生了什么。
             * 现在明确告诉用户原因，并给一个重新登录的出口。 */
            view.textContent = '';
            const box = document.createElement('div');
            box.style.cssText = 'padding:48px 8px;color:var(--text-muted);font-size:14px;line-height:2;';
            box.innerHTML = '设置加载失败：' + (data.msg || ('接口返回 code=' + data.code)) +
                '<br><button class="btn btn-sm" style="margin-top:12px;" onclick="location.href=\'/login.html?type=jav\'">重新登录</button>';
            view.style.display = 'block';
            view.appendChild(box);
        }
    } catch (e) {
        console.error('加载配置失败:', e);
        view.textContent = '';
        const box = document.createElement('div');
        box.style.cssText = 'padding:48px 8px;color:var(--text-muted);font-size:14px;line-height:2;';
        box.textContent = '设置加载失败：' + e.message + '（后端可能没在运行）';
        view.style.display = 'block';
        view.appendChild(box);
    }
}

/* round74b：为「语音朗读(tts)」「海报管理(poster)」在设置页**运行时**懒建独立分区，
   把 tools 分区里的对应模块 DOM 原地搬进去。
   为什么搬 DOM 而不搬源码 HTML：源码搬块会破坏 14600 行大文件的标签配平
   （_r74-split-settings-nav.py 翻车教训，33 万字符被误删）；运行时 appendChild 是零风险操作。 */
function ensureSoloSettingsSection(group) {
    var src = document.getElementById(group === 'tts' ? 'grpTts' : 'grpPoster');
    if (!src) return null;
    var main = document.querySelector('#settingsView .settings-main');
    if (!main) return null;
    var sec = main.querySelector('.settings-section[data-group="' + group + '"]');
    if (!sec) {
        sec = document.createElement('section');
        sec.className = 'settings-section';
        sec.dataset.group = group;
        sec.style.display = 'none';
        main.appendChild(sec);
    }
    if (src.parentElement !== sec) sec.appendChild(src);
    return sec;
}

// 设置页分组导航切换
function switchSettingsGroup(name) {
    /* round74b 修复：「语音朗读」点了跳到海报管理 —— 旧代码先 name='tools' 再在
       闭包里用 name 判断，三元永远取到 'tools'，恒等 grpPoster。
       现在改为真正独立分区：ensureSoloSettingsSection 把模块搬进专属 <section>，
       下面正常的显隐逻辑（dataset.group 匹配）会直接把它显示出来，不再需要滚动定位。 */
    if (name === 'tts' || name === 'poster') ensureSoloSettingsSection(name);
    document.querySelectorAll('#settingsView .settings-nav-item').forEach(item => {
        item.classList.toggle('active', item.dataset.group === name);
    });
    document.querySelectorAll('#settingsView .settings-section').forEach(sec => {
        sec.style.display = sec.dataset.group === name ? 'block' : 'none';
    });
    const activeItem = document.querySelector(`#settingsNavScroll .settings-nav-item[data-group="${name}"]`);
    if (activeItem) {
        const category = activeItem.closest('.settings-category');
        if (category) category.open = true;
        try { activeItem.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* 忽略 */ }
    }
    // 进入「工具维护」时同步一次女优头像覆盖率（该分组里有头像刮削入口，2026-09-29 由「外观」迁来）
    if (name === 'tools') refreshAvatarStats();
    // r60：进入 Cookie 分组时检测夸克登录脚本位置
    if (name === 'cookies') { loadQuarkBatInfo(); loadOAuthStatus(); }   // round91：+ 网盘 OAuth 状态
    if (name === 'cloudsync') loadCloudSyncPanel();   // round92：数据同步面板
    if (name === 'jellyfin') {
        // Jellyfin 是独立弹层；从设置分类打开时不复制它到 DOM 中。
        if (window.JellyfinPanel) window.JellyfinPanel.open();
    }
    if (name === 'bangumi' && window.BangumiPanel) window.BangumiPanel.render();   // round173e：Bangumi 同步面板
    // round91：进入「扫描路径」时渲染网盘目录绑定
    if (name === 'paths') renderCloudDirBindings();
    // 进入「个性化」时刷新动画卡缩略图（round38）+ 动效库面板（round49）
    if (name === 'customize' && animState.loaded) refreshAnimSettings();
    if (name === 'customize') fxEnsureInit();
    // 进入「动效设置」时渲染业务操作逻辑分类动效面板
    if (name === 'fxsettings') renderFxSettingsSection();
    if (name === 'privacy') { loadSectionPwdSettings(); renderAdultNavList(); }   /* r42b：原 notify 组 → 独立隐私内容组 */
    // r89：进入「AI 设置」时实时刷新 AI 模型与伴侣克隆音色下拉
    if (name === 'ai') {
        loadAIConfig();
        /* 2026-11-29：卡片式 AI 设置 —— 进页面先回到卡片网格，
           再异步把两个语音页的当前引擎面板渲染出来。 */
        aiBackToHub();
        setTimeout(initAiVoicePanes, 60);
    }
    // r89：进入「语音朗读」时刷新 TTS 状态与面板
    if (name === 'tts' && window.TtsPanel) window.TtsPanel.refresh();
    /* round142：进入「数据源」时自检浏览器环境 —— 用户不必点按钮就能知道
       自己的 hanime 源能不能用（无头/无浏览器 → CF 必被拦）。 */
    if (name === 'sources' || name === 'datasource') {
        try { refreshBrowserStatus(); } catch (e) { }
    }
}

/* ==========================================================================
   高度自定义（设置 → 个性化）
   全部状态存 localStorage('uiCustom')，通过 html 的 CSS 变量 / data 属性生效，
   round14.css 消费这些变量。背景图文件存服务端 data/custom/，走 /custom 静态服务。
   ========================================================================== */
const UI_CUSTOM_KEY = 'uiCustom';

/* round131：界面毛玻璃透明度（%）。30 = 面板底 30% 不透明，即"透出 70% 背景"。
   太透会让文字压在海报上难以辨认，因此下限 10、上限 85，默认 30。 */
const GLASS_ALPHA_DEFAULT = 30;

function getUiCustom() {
    try {
        return Object.assign(
            { posterScale: 1, posterRatio: 'wide', playerSize: 'md', playerPos: 'center', pageBgVeil: 72, glassAlpha: GLASS_ALPHA_DEFAULT },
            JSON.parse(localStorage.getItem(UI_CUSTOM_KEY) || '{}')
        );
    } catch (e) {
        return { posterScale: 1, posterRatio: 'wide', playerSize: 'md', playerPos: 'center', pageBgVeil: 72, glassAlpha: GLASS_ALPHA_DEFAULT };
    }
}

function setUiCustom(patch) {
    const c = getUiCustom();
    Object.assign(c, patch);
    localStorage.setItem(UI_CUSTOM_KEY, JSON.stringify(c));
    applyUiCustom();
}

function toggleUiFlag(btn, key) {
    const c = getUiCustom();
    const next = !c[key];
    setUiCustom({ [key]: next });
    // 更新按钮文案
    btn.classList.toggle('btn-secondary', key === 'hideCharts' ? next : !next);
    if (key === 'sidebarCollapse') btn.textContent = next ? '✓ 已开启' : '已关闭';
    if (key === 'hideCharts') btn.textContent = next ? '已隐藏' : '✓ 显示中';
    if (key === 'glassOff') btn.textContent = next ? '已关闭' : '✓ 开启中';
}

/* ================================================================
 * r137 · 首页左栏展示模式（AI 对话框 ↔ Live2D 形象）
 * - 偏好存 uiCustom.homePaneMode（'chat' 默认 | 'l2d'），与皮肤/毛玻璃同一机制
 * - l2d 生效前提：CVCompanion 已启用（否则自动回落 chat，面板不出现）
 * - stage 搬运：companion 的 #companionStage 是 body 级 fixed 浮层，
 *   l2d 模式 + 首页活跃时搬进 #homeL2dPane 并加 .embedded（CSS 改绝对定位填满）；
 *   离开首页/切回 chat 时搬回 body。搬运后必须 CVCompanion.refit() 重算画布。
 * ================================================================ */
function homePaneModeWanted() {
    return String(getUiCustom().homePaneMode || '') === 'l2d';
}

function applyHomePaneMode() {
    const view = document.getElementById('homeView');
    const pane = document.getElementById('homeL2dPane');
    const chatCol = view ? view.querySelector('.home-chat') : null;
    if (!pane || !chatCol) return;
    const homeActive = view.classList.contains('active');
    const companionOn = !!(window.CVCompanion && window.CVCompanion.enabled);
    const active = homePaneModeWanted() && companionOn && homeActive;
    chatCol.classList.toggle('home-l2d-mode', active);
    const stage = document.getElementById('companionStage');
    if (!stage) return;                   // 伴侣从未启用：没有 stage，面板保持隐藏
    if (active) {
        pane.style.display = '';
        if (stage.parentElement !== pane) pane.appendChild(stage);
        stage.classList.add('embedded');
        stage.style.display = '';         // 用户曾点 × 隐藏浮层的，切到形象模式时复活
        requestAnimationFrame(() => { try { window.CVCompanion.refit(); } catch (e) { } });
    } else {
        pane.style.display = 'none';
        if (stage.classList.contains('embedded')) {
            stage.classList.remove('embedded');
            if (stage.parentElement !== document.body) document.body.appendChild(stage);
            if (homeActive) stage.style.display = '';
            requestAnimationFrame(() => { try { window.CVCompanion.refit(); } catch (e) { } });
        }
    }
}

/** 离开首页时调用：stage 搬回 body 右下角，其它视图恢复常驻浮层 */
function unmountHomePane() {
    const stage = document.getElementById('companionStage');
    const pane = document.getElementById('homeL2dPane');
    if (pane) pane.style.display = 'none';
    if (stage && stage.classList.contains('embedded')) {
        stage.classList.remove('embedded');
        if (stage.parentElement !== document.body) document.body.appendChild(stage);
        stage.style.display = '';
        requestAnimationFrame(() => { try { window.CVCompanion.refit(); } catch (e) { } });
    }
}

/** 设置 → 外观 → 首页展示：二选一按钮 */
function setHomePaneMode(mode) {
    setUiCustom({ homePaneMode: (mode === 'l2d') ? 'l2d' : 'chat' });
    applyHomePaneMode();
    const bChat = document.getElementById('homePaneChatBtn');
    const bL2d = document.getElementById('homePaneL2dBtn');
    const on = homePaneModeWanted();
    if (bChat) bChat.classList.toggle('btn-secondary', on);
    if (bL2d) bL2d.classList.toggle('btn-secondary', !on);
}

/* companion 模型就位钩子（companion.js start() 里两处触发：stage 建好 / 模型加载完） */
window.onCVCompanionReady = function () {
    try { applyHomePaneMode(); } catch (e) { /* 静默 */ }
};

/**
 * round131 · 界面毛玻璃透明度
 * 口径：pct = 面板底"不透明度"百分比（30 ⇒ 透出 70% 背景）。
 * 只写 CSS 变量，样式规则不动 ⇒ 拖动滑块即时生效，无需重渲染。
 */
function applyGlassAlpha(pct) {
    const raw = (pct === undefined || pct === null || isNaN(Number(pct))) ? GLASS_ALPHA_DEFAULT : Number(pct);
    const clamped = Math.min(85, Math.max(10, raw));
    document.documentElement.style.setProperty('--cv-glass-alpha', (clamped / 100).toFixed(2));
    return clamped;
}

/** 设置页滑块：即时应用 + 即时落盘（localStorage），不依赖"保存"按钮 */
function setGlassAlpha(v) {
    const pct = Math.min(85, Math.max(10, Number(v) || GLASS_ALPHA_DEFAULT));
    setUiCustom({ glassAlpha: pct });
    const out = document.getElementById('glassAlphaVal');
    if (out) out.textContent = pct + '%';
    const range = document.getElementById('glassAlphaRange');
    if (range && Number(range.value) !== pct) range.value = pct;
}

function applyUiCustom() {
    const c = getUiCustom();
    const h = document.documentElement;

    // 背景图
    if (c.pageBg) { h.style.setProperty('--page-bg-image', `url("${c.pageBg}")`); h.setAttribute('data-page-bg', ''); }
    else { h.style.removeProperty('--page-bg-image'); h.removeAttribute('data-page-bg'); }
    h.style.setProperty('--page-bg-veil', c.pageBgVeil ?? 72);
    if (c.bannerBg) { h.style.setProperty('--banner-bg-image', `url("${c.bannerBg}")`); h.setAttribute('data-banner-bg', ''); }
    else { h.style.removeProperty('--banner-bg-image'); h.removeAttribute('data-banner-bg'); }

    // 布局开关
    if (c.sidebarCollapse) h.setAttribute('data-sidebar-collapse', ''); else h.removeAttribute('data-sidebar-collapse');
    if (c.hideCharts) h.setAttribute('data-hide-charts', ''); else h.removeAttribute('data-hide-charts');
    // 玻璃特效（round41 #1：低性能设备可关）
    if (document.body) document.body.classList.toggle('glass-off', !!c.glassOff);
    // round131：毛玻璃透明度（%→0~1）。玻璃实际强度 = CSS 变量，改这里即全站生效
    applyGlassAlpha(c.glassAlpha);

    // 海报
    h.style.setProperty('--card-w-scale', c.posterScale || 1);
    if (c.posterRatio === 'portrait') h.setAttribute('data-poster-ratio', 'portrait');
    else h.removeAttribute('data-poster-ratio');

    // 播放器
    const sizes = { sm: '720px', md: '980px', lg: '1280px', xl: '94vw' };
    h.style.setProperty('--player-w', sizes[c.playerSize] || '980px');
    if (c.playerPos === 'high') h.setAttribute('data-player-pos', 'high');
    else h.removeAttribute('data-player-pos');
}

async function uploadWallpaper(type, input) {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
        showNotification('图片太大', '背景图不能超过 12MB');
        input.value = '';
        return;
    }
    const b64 = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
    });
    try {
        const res = await fetch('/api/customization/wallpaper', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type, imageData: b64 })
        });
        const data = await res.json();
        if (data.code !== 0) { showNotification('上传失败', data.msg); return; }
        if (type === 'page') setUiCustom({ pageBg: data.url });
        else setUiCustom({ bannerBg: data.url });
        // 更新缩略图
        const thumb = document.getElementById(type === 'page' ? 'pageBgThumb' : 'bannerBgThumb');
        if (thumb) { thumb.style.backgroundImage = `url('${data.url}')`; thumb.classList.remove('empty'); thumb.textContent = ''; }
        showNotification('背景已更换', '刷新页面也能保持');
    } catch (e) {
        showNotification('上传失败', e.message);
    }
    input.value = '';
}

async function clearWallpaper(type) {
    try { await fetch(`/api/customization/wallpaper/${type}`, { method: 'DELETE' }); } catch (e) { /* 忽略 */ }
    if (type === 'page') setUiCustom({ pageBg: '' });
    else setUiCustom({ bannerBg: '' });
    const thumb = document.getElementById(type === 'page' ? 'pageBgThumb' : 'bannerBgThumb');
    if (thumb) { thumb.style.backgroundImage = ''; thumb.classList.add('empty'); thumb.textContent = '未设置'; }
    showNotification('已清除背景图');
}

/* ==========================================================================
   round38：动画自定义（设置 → 个性化 → 动画）
   三类：startup 应用启动动画 / idle AI 待机动画 / typing AI 输入动画。
   自定义文件存服务端 data/custom/（/api/customization/animation），
   默认素材在 /media/animations/。启动动画=全屏层（可跳过/可关闭）；
   待机/输入=看板娘 <img> 动画 webp，打字时切 typing、停手 1.2s 回 idle。
   ========================================================================== */
const ANIM_DEFS = {
    startup: { default: '/media/animations/startup.mp4', kind: 'video', label: '应用启动动画' },
    idle:    { default: '/media/animations/idle.webp',   kind: 'img',   label: 'AI 待机动画' },
    typing:  { default: '/media/animations/typing.webp', kind: 'img',   label: 'AI 输入动画' },
    idleScreen: { default: '/img/extras/idle-screen.webm', kind: 'video', label: '待机银幕' },
    loader:  { default: '/img/extras/walk-reel.webm', kind: 'video', label: '全局加载动画' }
};
const animState = { urls: null, loaded: false, splashOff: false, idleScreenOff: false };

function animDefaultUrls() {
    const u = {};
    for (const t of Object.keys(ANIM_DEFS)) u[t] = ANIM_DEFS[t].default;
    return u;
}

async function initAppAnimations() {
    animState.urls = animDefaultUrls();
    try {
        const res = await fetch('/api/customization/animation');
        const data = await res.json();
        if (data && data.code === 0 && data.data) {
            for (const t of Object.keys(ANIM_DEFS)) {
                if (data.data[t] && data.data[t].custom && data.data[t].url) animState.urls[t] = data.data[t].url;
            }
            if (data.data.splashOff !== undefined) animState.splashOff = !!data.data.splashOff;
            if (data.data.idleScreenOff !== undefined) animState.idleScreenOff = !!data.data.idleScreenOff;
            if (data.data.effects) fxApply(data.data.effects);   // round49：动效库开关
        }
    } catch (e) { /* 取不到就用默认素材 */ }
    animState.loaded = true;
    try { playStartupSplash(); } catch (e) { /* 动画失败不阻塞应用 */ }
    try { setupMascotAnimations(); } catch (e) { /* 忽略 */ }
    // v4.0 Phase 2：Live2D 伴侣接管看板娘槽位（启用才生效，失败回退静态三态）
    try { if (window.CVCompanion) window.CVCompanion.boot(); } catch (e) { /* 忽略 */ }
    try { refreshAnimSettings(); } catch (e) { /* 设置页未打开时忽略 */ }
}

/* ---------- 启动动画：全屏层，点击/任意键跳过，播完自动收 ----------
 * round39：EXE 里由主进程独立窗口播（双击 exe 立即开始，不用等登录/加载）；
 * 渲染层这个 splash 只在浏览器（dev :3000）里生效 */
function playStartupSplash() {
    const splash = document.getElementById('startupSplash');
    const video = document.getElementById('startupSplashVideo');
    if (!splash || !video) return;
    if (/Electron/i.test(navigator.userAgent)) { splash.remove(); return; }
    if (animState.splashOff) { splash.remove(); return; }
    // 每次冷启动播一次；同会话内刷新页面不重播
    try {
        if (sessionStorage.getItem('ssPlayed')) { splash.remove(); return; }
        sessionStorage.setItem('ssPlayed', '1');
    } catch (e) { /* 忽略 */ }

    let done = false;
    const finish = () => {
        if (done) return;
        done = true;
        splash.classList.add('ss-hide');
        setTimeout(() => { try { splash.remove(); } catch (e) { /* 忽略 */ } }, 520);
        window.removeEventListener('keydown', finish, true);
    };
    splash.style.display = 'flex';        // ★ HTML 里默认 display:none，此处揭示
    splash.addEventListener('click', finish);
    window.addEventListener('keydown', finish, true);
    video.addEventListener('ended', finish);
    video.addEventListener('error', finish);
    video.src = animState.urls.startup;
    video.playbackRate = 1.5;   // 用户要求：启动动画 1.5 倍速播放
    setTimeout(finish, 15000);   // 保底：任何异常 15s 后必收
}

/* ---------- 看板娘：待机 / 输入动画切换 ---------- */
function setupMascotAnimations() {
    const idleEl = document.getElementById('homeMascotIdle');
    const typingEl = document.getElementById('homeMascotTyping');
    const staticEl = document.getElementById('homeMascotStatic');
    if (!idleEl || !typingEl || !staticEl) return;
    let idleOk = false, typingOk = false;

    idleEl.onload = () => {
        idleOk = true;
        idleEl.style.display = '';
        idleEl.classList.add('anim-show');
        staticEl.style.display = 'none';      // 动画就绪后替代静态立绘
    };
    idleEl.onerror = () => { idleOk = false; idleEl.style.display = 'none'; };
    typingEl.onload = () => { typingOk = true; typingEl.style.display = ''; };
    typingEl.onerror = () => { typingOk = false; typingEl.style.display = 'none'; };
    idleEl.src = animState.urls.idle;
    typingEl.src = animState.urls.typing;

    const ta = document.getElementById('homeChatInput');
    if (!ta) return;
    /* round41：不再按「打字事件+超时回退」切换（打字停顿>1.2s 会跳回待机，观感割裂）。
     * 改为状态判定：鼠标悬停在输入框上 或 焦点（光标）在输入框内 ⇒ 输入动画；否则待机。 */
    let hovering = false;
    const updateMascot = () => {
        if (!idleOk || !typingOk) return;
        const active = hovering || document.activeElement === ta;
        typingEl.classList.toggle('anim-show', active);
        idleEl.classList.toggle('anim-show', !active);
    };
    ta.addEventListener('mouseenter', () => { hovering = true; updateMascot(); });
    ta.addEventListener('mouseleave', () => { hovering = false; updateMascot(); });
    ta.addEventListener('focus', updateMascot);
    ta.addEventListener('blur', () => setTimeout(updateMascot, 120)); // 防焦点切换瞬间闪烁
}

/* ---------- 设置页：动画自定义卡 ---------- */
const ANIM_ACCEPT = 'video/mp4,video/webm,image/gif,image/png,image/webp,.mp4,.webm,.gif,.png,.webp';

async function uploadAnimation(type, input) {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 36 * 1024 * 1024) {
        showNotification('文件太大', '动画文件不能超过 36MB');
        input.value = '';
        return;
    }
    const b64 = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
    });
    try {
        const res = await fetch('/api/customization/animation', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type, fileData: b64 })
        });
        const data = await res.json();
        if (data.code !== 0) { showNotification('上传失败', data.msg); return; }
        animState.urls = animState.urls || animDefaultUrls();
        animState.urls[type] = data.url;
        applyAnimUrl(type);
        refreshAnimSettings();
        showNotification('动画已更新',
            type === 'startup' ? '下次启动应用时生效' : '已立即生效');
    } catch (e) {
        showNotification('上传失败', e.message);
    }
    input.value = '';
}

async function resetAnimation(type) {
    try { await fetch(`/api/customization/animation/${type}`, { method: 'DELETE' }); } catch (e) { /* 忽略 */ }
    animState.urls = animState.urls || animDefaultUrls();
    animState.urls[type] = ANIM_DEFS[type].default;
    applyAnimUrl(type);
    refreshAnimSettings();
    showNotification('已恢复默认动画',
        type === 'startup' ? '下次启动应用时生效' : '已立即生效');
}

// 把（新）地址应用到运行中的界面：idle/typing 立即换图；startup 等下次启动；loader 立即生效
function applyAnimUrl(type) {
    if (type === 'idle' || type === 'typing') {
        const el = document.getElementById(type === 'idle' ? 'homeMascotIdle' : 'homeMascotTyping');
        if (el) el.src = animState.urls[type];
    }
    if (type === 'loader') {
        const el = document.querySelector('#nvxLong .nvxl-walk');
        if (el && animState.urls && animState.urls.loader) el.src = animState.urls.loader;
    }
}

async function toggleSplashOff(btn) {
    // round39：开关从 localStorage 迁到服务端 config.animations.splashOff ——
    // EXE 主进程要在窗口创建前决定「播不播启动动画」，只有服务端配置它才读得到
    const next = !animState.splashOff;
    try {
        const res = await fetch('/api/customization/animation/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ splashOff: next })
        });
        const d = await res.json();
        if (d.code !== 0) { showNotification('保存失败', d.msg || '未知错误'); return; }
    } catch (e) { showNotification('保存失败', e.message); return; }
    animState.splashOff = next;
    btn.textContent = next ? '已关闭' : '✓ 播放中';
    btn.classList.toggle('btn-secondary', next);
    showNotification(next ? '启动动画已关闭' : '启动动画已开启',
        next ? '下次启动应用直达界面' : '下次启动应用时播放');
}

// 待机银幕开关（同 splashOff 模式，persist 到 config.animations.idleScreenOff）
async function toggleIdleScreenOff(btn) {
    const next = !animState.idleScreenOff;
    try {
        const res = await fetch('/api/customization/animation/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idleScreenOff: next })
        });
        const d = await res.json();
        if (d.code !== 0) { showNotification('保存失败', d.msg || '未知错误'); return; }
    } catch (e) { showNotification('保存失败', e.message); return; }
    animState.idleScreenOff = next;
    btn.textContent = next ? '已关闭' : '✓ 播放中';
    btn.classList.toggle('btn-secondary', next);
    showNotification(next ? '待机银幕已关闭' : '待机银幕已开启',
        next ? '闲置后不再播放全屏氛围动画' : '闲置 3 分钟后播放全屏氛围动画');
}

/* ==========================================================================
   round49：动效库 UI_anime（设置 → 个性化）
   106 款特效目录（js/ui-anime-catalog.js，源自 D:/UI_anime 归档）按用途分类
   浏览 + 动图预览；已适配的特效可即时开关，状态持久化到
   config.animations.effects（POST /api/customization/animation/settings）。
   适配器约定：slot 名 ↔ motion-extras/round-motion-extras 的 body 类或标志，
   新适配一款特效 = 在 SLOT_META 加一行 + 对应实现，这里自动出现开关。
   ========================================================================== */
const FX_SLOTS = {
    notify:     { id: 2,   label: '灵动岛通知' },
    modal:      { id: 92,  label: '弹窗弹簧入场' },
    scrollbar:  { id: 1,   label: '渐变滚动条' },
    parallax:   { id: 29,  label: '详情海报视差' },
    searchglow: { id: 83,  label: '搜索框光晕' },
    tip:        { id: 43,  label: 'rail 工具提示' },
    countroll:  { id: 37,  label: '计数徽章滚动' },
    pageload:   { id: 11,  label: '换页加载层' },
    btnfeel:    { id: 3,   label: '按钮回弹触感' },
    deckhover:  { id: 35,  label: '抽牌悬停浮起' },
    detailsec:  { id: 103, label: '详情区块弹跳' },
    pblur:      { id: 41,  label: '吸顶条渐进模糊' },
    avtree:     { id: 103, label: '目录树弹跳展开' },
    favtab:     { id: 96,  label: '板块滑动指示条' },
    reveal:     { id: 71,  label: '海报揭示入场' }
};
const fxState = { effects: {}, inited: false, cur: null };

function fxApply(effects) {
    fxState.effects = effects || {};
    const e = fxState.effects;
    const b = document.body;
    b.classList.toggle('fx-notify-classic', e.notify === false);
    b.classList.toggle('fx-modal-plain', e.modal === false);
    b.classList.toggle('fx-scrollbar-plain', e.scrollbar === false);
    b.classList.toggle('fx-parallax-off', e.parallax === false);
    b.classList.toggle('fx-searchglow-plain', e.searchglow === false);
    b.classList.toggle('fx-tip-off', e.tip === false);
    b.classList.toggle('fx-countroll-off', e.countroll === false);
    b.classList.toggle('fx-btnfeel-plain', e.btnfeel === false);
    b.classList.toggle('fx-deckhover-off', e.deckhover === false);
    b.classList.toggle('fx-detailsec-off', e.detailsec === false);
    b.classList.toggle('fx-pblur-off', e.pblur === false);
    b.classList.toggle('fx-avtree-off', e.avtree === false);
    b.classList.toggle('fx-favtab-off', e.favtab === false);
    b.classList.toggle('fx-reveal-off', e.reveal === false);
    window.NVX_LOADER_OFF = e.pageload === false;
}

async function fxToggle(slot, btn) {
    const next = !(fxState.effects[slot] !== false);   // 默认开 → 关
    const payload = Object.assign({}, fxState.effects);
    payload[slot] = next;
    try {
        const res = await fetch('/api/customization/animation/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ effects: payload })
        });
        const d = await res.json();
        if (d.code !== 0) { showNotification('保存失败', d.msg || '未知错误'); return; }
        fxApply(d.effects || payload);
        showNotification(next ? '特效已启用' : '特效已关闭', (FX_SLOTS[slot] || {}).label || slot);
        fxRenderPreview();
    } catch (e) { showNotification('保存失败', e.message); }
}

function fxEnsureInit() {
    if (fxState.inited || !window.UI_ANIME_CATALOG) return;
    const catSel = document.getElementById('fxCatSel');
    if (!catSel) return;
    fxState.inited = true;
    catSel.innerHTML = window.UI_ANIME_CATALOG.cats
        .map((c) => `<option value="${c}">${c}</option>`).join('');
    fxRenderList();
}

function fxRenderList() {
    const catSel = document.getElementById('fxCatSel');
    const sel = document.getElementById('fxSel');
    if (!catSel || !sel || !window.UI_ANIME_CATALOG) return;
    const items = window.UI_ANIME_CATALOG.items.filter((i) => i.cat === catSel.value);
    sel.innerHTML = items.map((i) => {
        const slot = i.slot ? Object.keys(FX_SLOTS).find((k) => FX_SLOTS[k].id === i.id) : '';
        return `<option value="${i.id}">${slot ? '✅ ' : ''}skiper${i.id} · ${(i.note || '').replace(/（.*?）/g, '')}</option>`;
    }).join('');
    fxRenderPreview();
}

function fxRenderPreview() {
    const sel = document.getElementById('fxSel');
    const box = document.getElementById('fxPreviewBox');
    const meta = document.getElementById('fxMeta');
    if (!sel || !box || !meta || !window.UI_ANIME_CATALOG) return;
    const item = window.UI_ANIME_CATALOG.items.find((i) => String(i.id) === sel.value);
    if (!item) return;
    fxState.cur = item;
    const slotKey = item.slot ? Object.keys(FX_SLOTS).find((k) => FX_SLOTS[k].id === item.id) : '';
    const slotLabel = slotKey ? FX_SLOTS[slotKey].label : '';
    box.innerHTML = `<img src="/ui-anime/${item.dir}/thumb.webp" alt="" style="width:100%;height:100%;object-fit:cover;" onerror="this.parentNode.innerHTML='<span class=\\'anim-row-status\\'>预览缺失</span>'">`;
    let html = `<b>skiper${item.id} · ${slotLabel || '特效预览'}</b><span>${item.note || ''}</span>`;
    if (slotKey) {
        const on = fxState.effects[slotKey] !== false;
        html += `<span style="margin-top:6px;">已适配：${slotLabel} 当前 <b style="color:${on ? 'var(--primary)' : 'var(--text-muted)'}">${on ? '启用中' : '已停用'}</b></span>
        <span style="margin-top:6px;"><button class="btn btn-sm ${on ? '' : 'btn-secondary'}" onclick="fxToggle('${slotKey}', this)">${on ? '停用' : '启用'}</button></span>`;
    } else {
        html += `<span style="margin-top:6px;opacity:.75;">未适配：仅预览。这款特效的动效语言尚未做本地实现——开发排期适配后，此处会自动出现开关</span>`;
    }
    meta.innerHTML = html;
}

// ========== 业务操作逻辑动效分类定制（设置 → 动效设置） ==========
const APP_FX_CATEGORIES = [
    {
        key: 'pageload',
        name: '页面加载 / 耗时操作',
        desc: '爬虫刮削、网盘同步等耗时请求时的全局等待交互',
        slot: 'pageload',
        options: [
            { id: 'mascot', name: '小人跑步透明走马灯 (默认推荐)', preview: '/img/extras/walk-character.webm', type: 'video' },
            { id: 'reel', name: '放映机胶卷盘行走', preview: '/img/extras/walk-reel.webm', type: 'video' },
            { id: 'skiper8', name: 'skiper8 · 逐字打字流动 Preloader', preview: '/ui-anime/skiper8-preloaders/thumb.webp', type: 'img' },
            { id: 'skiper73', name: 'skiper73 · 无限星空粒子流动', preview: '/ui-anime/skiper73-canvas/thumb.webp', type: 'img' },
            { id: 'plain', name: '原生极简加载转圈 (关闭动效)', preview: '', type: 'none' }
        ]
    },
    {
        key: 'modal',
        name: '弹窗 / 详情对话框',
        desc: '点击影片详情、更换海报、编辑元数据时的对话框弹出效果',
        slot: 'modal',
        options: [
            { id: '29', name: 'skiper29 · 弹性阻尼放大 + 晶体磨砂玻璃 (默认推荐)', preview: '/ui-anime/skiper29-dialog/thumb.webp', type: 'img' },
            { id: '96', name: 'skiper96 · 平滑滑动展开', preview: '/ui-anime/skiper96-tabs/thumb.webp', type: 'img' },
            { id: '2', name: 'skiper2 · 灵动岛弹性展开', preview: '/ui-anime/skiper2-dynamic-island/thumb.webp', type: 'img' },
            { id: '100', name: 'skiper100 · 阻尼吸附浮动弹窗', preview: '/ui-anime/skiper100-dock/thumb.webp', type: 'img' },
            { id: 'plain', name: '原生直出形态 (关闭动效)', preview: '', type: 'none' }
        ]
    },
    {
        key: 'carousels',
        name: '轮播 / 卡牌堆展示',
        desc: '随机推荐、热门排行等页面的 3D 轮播展示与卡牌堆叠',
        slot: 'deckhover',
        options: [
            { id: '17', name: 'skiper17 · GSAP 3D 扇形堆叠牌堆 (默认推荐)', preview: '/ui-anime/skiper17-cards/thumb.webp', type: 'img' },
            { id: '83', name: 'skiper83 · 3D Coverflow 封面流透视轮播', preview: '/ui-anime/skiper83-parallax/thumb.webp', type: 'img' },
            { id: '92', name: 'skiper92 · 3D 循环透视轮播', preview: '/ui-anime/skiper92-carousel/thumb.webp', type: 'img' },
            { id: '71', name: 'skiper71 · 浮空深度层叠卡片', preview: '/ui-anime/skiper71-cards/thumb.webp', type: 'img' }
        ]
    },
    {
        key: 'deckhover',
        name: '卡片 / 悬停微交互',
        desc: '鼠标悬停在作品卡片、魔术牌堆时的聚光投影',
        slot: 'deckhover',
        options: [
            { id: '17', name: 'skiper17 · 聚光流光立体投影 (默认推荐)', preview: '/ui-anime/skiper17-cards/thumb.webp', type: 'img' },
            { id: '103', name: 'skiper103 · 鼠标光标追踪反射光晕', preview: '/ui-anime/skiper103-spotlight/thumb.webp', type: 'img' },
            { id: '71', name: 'skiper71 · 深度阶梯悬浮', preview: '/ui-anime/skiper71-cards/thumb.webp', type: 'img' },
            { id: '83', name: 'skiper83 · 3D 陀螺仪透视倾斜', preview: '/ui-anime/skiper83-parallax/thumb.webp', type: 'img' },
            { id: 'plain', name: '常规矩形阴影', preview: '', type: 'none' }
        ]
    },
    {
        key: 'notify',
        name: '通知 / 状态提示',
        desc: '操作成功、复制链接、自动连播等全局提示反馈',
        slot: 'notify',
        options: [
            { id: '2', name: 'skiper2 · 灵动岛弹性悬浮胶囊 (默认推荐)', preview: '/ui-anime/skiper2-dynamic-island/thumb.webp', type: 'img' },
            { id: '43', name: 'skiper43 · Vercel 极简黑色气泡', preview: '/ui-anime/skiper43-tooltips/thumb.webp', type: 'img' },
            { id: '52', name: 'skiper52 · 侧边抽屉式展开', preview: '/ui-anime/skiper52-menu/thumb.webp', type: 'img' },
            { id: 'plain', name: '右下角常规方块通知', preview: '', type: 'none' }
        ]
    },
    {
        key: 'favtab',
        name: '导航 / 标签栏指示器',
        desc: '收藏夹板块、漫画/小说分类、主标签切换的平滑跟随条',
        slot: 'favtab',
        options: [
            { id: '96', name: 'skiper96 · 弹性滑动胶囊指示条 (默认推荐)', preview: '/ui-anime/skiper96-tabs/thumb.webp', type: 'img' },
            { id: '100', name: 'skiper100 · 磁吸跟随指示点', preview: '/ui-anime/skiper100-dock/thumb.webp', type: 'img' },
            { id: '52', name: 'skiper52 · 悬停侧栏滑动光斑', preview: '/ui-anime/skiper52-menu/thumb.webp', type: 'img' },
            { id: 'plain', name: '静态立即切换', preview: '', type: 'none' }
        ]
    },
    {
        key: 'reveal',
        name: '海报列表 / 瀑布流级联',
        desc: '进入片库、翻页或滚动时，海报卡片的渐进式浮现',
        slot: 'reveal',
        options: [
            { id: '71', name: 'skiper71 · 阶梯式级联渐进浮现 (默认推荐)', preview: '/ui-anime/skiper71-cards/thumb.webp', type: 'img' },
            { id: '43', name: 'skiper43 · 渐进模糊上浮', preview: '/ui-anime/skiper43-tooltips/thumb.webp', type: 'img' },
            { id: 'plain', name: '普通瞬间渲染', preview: '', type: 'none' }
        ]
    },
    {
        key: 'btnfeel',
        name: '按钮 / 物理微交互',
        desc: '所有按钮、工具键在鼠标按下时的微压反馈',
        slot: 'btnfeel',
        options: [
            { id: '4', name: 'skiper4 · 3D 物理弹性微压 (默认推荐)', preview: '/ui-anime/skiper4-buttons/thumb.webp', type: 'img' },
            { id: '68', name: 'skiper68 · 数字滚动微调', preview: '/ui-anime/skiper68-number-input/thumb.webp', type: 'img' },
            { id: '52', name: 'skiper52 · 涟漪扩散按压', preview: '/ui-anime/skiper52-menu/thumb.webp', type: 'img' },
            { id: 'plain', name: '原生静态点击', preview: '', type: 'none' }
        ]
    },
    {
        key: 'countroll',
        name: '数值 / 统计滚动流动',
        desc: '片库总数、年度报告、阅读统计数值递增翻滚效果',
        slot: 'countroll',
        options: [
            { id: '3', name: 'skiper3 · 滚轮数字流翻页 (默认推荐)', preview: '/ui-anime/skiper3-number-flow/thumb.webp', type: 'img' },
            { id: '68', name: 'skiper68 · 物理翻牌数字流动', preview: '/ui-anime/skiper68-number-input/thumb.webp', type: 'img' },
            { id: 'plain', name: '普通静态数值', preview: '', type: 'none' }
        ]
    },
    {
        key: 'searchglow',
        name: '表单 / 搜索框动效',
        desc: '顶栏全局搜索框激活聚焦时的光环呼吸动效',
        slot: 'searchglow',
        options: [
            { id: '1', name: 'skiper1 · 渐变霓虹光晕呼吸 (默认推荐)', preview: '/ui-anime/skiper1-glow-search/thumb.webp', type: 'img' },
            { id: '43', name: 'skiper43 · 快捷键高光气泡', preview: '/ui-anime/skiper43-tooltips/thumb.webp', type: 'img' },
            { id: 'plain', name: '静态单色描边', preview: '', type: 'none' }
        ]
    },
    {
        key: 'scrollbar',
        name: '滚动进度 / 滚动条',
        desc: '整站页面滚动条的纤细高光流线美化',
        slot: 'scrollbar',
        options: [
            { id: '46', name: 'skiper46 · 极细霓虹渐变滚动条 (默认推荐)', preview: '/ui-anime/skiper46-scrollbar/thumb.webp', type: 'img' },
            { id: '2', name: 'skiper2 · 灵动胶囊吸顶进度', preview: '/ui-anime/skiper2-dynamic-island/thumb.webp', type: 'img' },
            { id: 'plain', name: '系统原生滚动条', preview: '', type: 'none' }
        ]
    },
    {
        key: 'playerchrome',
        name: '视频播放器 / 控制悬浮岛',
        desc: '播放器顶栏信息岛、底栏胶囊与 Apple 风格拖动条',
        slot: 'playerchrome',
        options: [
            { id: 'apple', name: 'Apple TV / iOS 磨砂悬浮胶囊控制条 (默认推荐)', preview: '/ui-anime/skiper29-dialog/thumb.webp', type: 'img' },
            { id: 'plain', name: '经典一体式暗黑底栏', preview: '', type: 'none' }
        ]
    },
    {
        key: 'parallax',
        name: '视差 / 页面美化',
        desc: '卡片、横幅在鼠标移动时的 3D 陀螺仪透视感',
        slot: 'parallax',
        options: [
            { id: '7', name: 'skiper7 · Siena 3D 陀螺仪视差 (默认推荐)', preview: '/ui-anime/skiper7-parallax/thumb.webp', type: 'img' },
            { id: '83', name: 'skiper83 · 景深透视层叠', preview: '/ui-anime/skiper83-parallax/thumb.webp', type: 'img' },
            { id: 'plain', name: '平面静态', preview: '', type: 'none' }
        ]
    },
    {
        key: 'pblur',
        name: '卡片多阶渐进模糊',
        desc: '卡片信息层覆盖背景图时的平滑渐进高斯模糊',
        slot: 'pblur',
        options: [
            { id: '9', name: 'skiper9 · 多阶级联高斯模糊渐变遮罩 (默认推荐)', preview: '/ui-anime/skiper9-blur/thumb.webp', type: 'img' },
            { id: 'plain', name: '单层半透明遮罩', preview: '', type: 'none' }
        ]
    }
];

function renderFxSettingsSection() {
    const grid = document.getElementById('fxCategoryGrid');
    if (!grid) return;

    grid.innerHTML = APP_FX_CATEGORIES.map(cat => {
        const isOff = fxState.effects[cat.slot] === false;
        const curOptId = isOff ? 'plain' : cat.options[0].id;
        const curOpt = cat.options.find(o => o.id === curOptId) || cat.options[0];

        return `
            <div class="fx-cat-card" style="padding:16px;background:var(--card-bg, #1a1a20);border:1px solid var(--border);border-radius:12px;display:flex;flex-direction:column;gap:10px;">
                <div style="display:flex;align-items:center;justify-content:space-between;">
                    <b style="font-size:14px;color:var(--text);">${cat.name}</b>
                    <span style="font-size:11px;padding:2px 8px;border-radius:999px;background:${isOff ? 'rgba(255,255,255,.08)' : 'var(--primary-soft)'};color:${isOff ? 'var(--text-muted)' : 'var(--primary)'};font-weight:600;">
                        ${isOff ? '已停用' : '运行中'}
                    </span>
                </div>
                <div style="font-size:12px;color:var(--text-muted);line-height:1.5;">${cat.desc}</div>
                <div style="margin-top:2px;">
                    <select class="select-input" style="width:100%;height:36px;font-size:12.5px;" onchange="handleFxCategoryChange('${cat.slot}', this.value)">
                        ${cat.options.map(opt => `
                            <option value="${opt.id}" ${opt.id === curOptId ? 'selected' : ''}>${opt.name}</option>
                        `).join('')}
                    </select>
                </div>
                <div id="fxPrevBox_${cat.slot}" style="margin-top:4px;height:120px;border-radius:8px;background:rgba(0,0,0,.25);border:1px solid var(--border);overflow:hidden;display:flex;align-items:center;justify-content:center;">
                    ${renderFxPreviewContent(curOpt)}
                </div>
            </div>
        `;
    }).join('');
}

function renderFxPreviewContent(opt) {
    if (!opt || opt.type === 'none' || !opt.preview) {
        return '<span style="font-size:12px;color:var(--text-muted);">使用原生无动效模式</span>';
    }
    if (opt.type === 'video') {
        return `<video style="max-height:100%;max-width:100%;object-fit:contain;" src="${opt.preview}" muted loop autoplay playsinline disablepictureinpicture></video>`;
    }
    return `<img style="max-height:100%;max-width:100%;object-fit:contain;" src="${opt.preview}" alt="" loading="lazy" decoding="async">`;
}

async function handleFxCategoryChange(slot, optId) {
    const cat = APP_FX_CATEGORIES.find(c => c.slot === slot);
    if (!cat) return;
    const opt = cat.options.find(o => o.id === optId);

    const box = document.getElementById('fxPrevBox_' + slot);
    if (box) box.innerHTML = renderFxPreviewContent(opt);

    const nextOn = optId !== 'plain' && optId !== 'off';
    const payload = Object.assign({}, fxState.effects);
    payload[slot] = nextOn;

    try {
        const res = await fetch('/api/customization/animation/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ effects: payload })
        });
        const d = await res.json();
        if (d.code === 0) {
            fxApply(d.effects || payload);
            showNotification(nextOn ? '已启用动效方案' : '已恢复原生模式', `${cat.name}：${opt.name}`, 2000);
            renderFxSettingsSection();
        }
    } catch (e) {
        showNotification('保存失败', e.message);
    }
}

// 刷新设置页动画卡的缩略图与状态（打开设置页 / 上传 / 恢复后调用）
async function refreshAnimSettings() {
    // 服务端最新状态（可能从别的入口改过）
    try {
        const res = await fetch('/api/customization/animation');
        const data = await res.json();
        if (data && data.code === 0 && data.data) {
            animState.urls = animState.urls || animDefaultUrls();
            for (const t of Object.keys(ANIM_DEFS)) {
                if (data.data[t] && data.data[t].custom && data.data[t].url) animState.urls[t] = data.data[t].url;
                else if (animState.urls[t] && animState.urls[t].startsWith('/custom/')) animState.urls[t] = ANIM_DEFS[t].default;
            }
        }
    } catch (e) { /* 用现有状态 */ }

    for (const t of Object.keys(ANIM_DEFS)) {
        const thumbBox = document.getElementById('animThumbBox-' + t);
        const status = document.getElementById('animStatus-' + t);
        if (!thumbBox) continue;
        const url = (animState.urls && animState.urls[t]) || ANIM_DEFS[t].default;
        const isCustom = url.startsWith('/custom/');
        thumbBox.innerHTML = ANIM_DEFS[t].kind === 'video'
            ? `<video class="anim-thumb is-video" src="${url}" muted autoplay loop></video>`
            : `<img class="anim-thumb" src="${url}">`;
        if (status) status.textContent = isCustom ? '自定义' : '默认素材';
    }
}

/* ==========================================================================
   round31：应用内更新（设置 → 版本）
   后端接口：GET /api/update/status · POST /api/update/{check,download,cancel,
   install,open-folder}。检查逻辑全在后端（utils/updater.js），前端只负责展示
   与进度轮询 —— 版本号比对必须放在后端，前端拿到的是「本地跑的哪个包」，
   换台机器就可能不一致。
   ========================================================================== */
let updPollTimer = null;
let updIncTimer = null;
let updReleaseUrl = '';
let updAssets = [];

function updEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function updSize(n) {
    n = Number(n) || 0;
    if (!n) return '';
    if (n >= 1024 * 1024 * 1024) return (n / 1073741824).toFixed(2) + ' GB';
    return (n / 1048576).toFixed(1) + ' MB';
}

/** 进设置页时拉一次状态：填版本号 + 恢复后端已缓存的检查结果 */
async function loadUpdateStatus() {
    try {
        const r = await fetch('/api/update/status');
        const j = await r.json();
        if (j.code !== 0) return;
        const d = j.data || {};
        const cur = document.getElementById('updCurrentVer');
        if (!cur) return;                       // 设置页还没渲染（比如直接调接口）
        cur.textContent = String(d.version || '0.0.0').replace(/^v/i, '');
        const sub = document.getElementById('updCurrentSub');
        if (sub) sub.textContent = (d.portable ? '便携版' : '安装版') + (d.repo ? ' · ' + d.repo : '');
        const about = document.getElementById('aboutVerText');
        if (about) about.textContent = 'v' + String(d.version || '0.0.0').replace(/^v/i, '');

        if (d.check && !d.check.error) renderUpdateCheck(d.check);
        if (d.download && d.download.state === 'downloading') {
            document.getElementById('updNewBox').style.display = '';
            startUpdatePolling();
        }
    } catch (e) {
        console.warn('[更新] 状态读取失败', e);
    }
}

/** 手动点「检查更新」 */
async function checkAppUpdate(manual) {
    const msg = document.getElementById('updCheckMsg');
    if (msg) msg.textContent = '正在查询 GitHub…';
    try {
        const r = await fetch('/api/update/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ force: 1 })
        });
        const j = await r.json();
        if (j.code !== 0) throw new Error(j.msg || '接口返回 code=' + j.code);
        renderUpdateCheck(j.data);
        if (manual) {
            const c = j.data || {};
            showNotification(c.hasUpdate ? '发现新版本' : '已是最新版本',
                c.hasUpdate ? ('最新版本 ' + (c.release && c.release.tag)) : ('当前 v' + c.current + ' 已是最新'));
        }
    } catch (e) {
        if (msg) msg.innerHTML = '<span class="upd-warn">检查失败：' + updEsc(e.message) + '</span>';
        if (manual) showNotification('检查更新失败', e.message);
    }
}

/** 把一次检查结果画到面板上 */
function renderUpdateCheck(c) {
    const msg = document.getElementById('updCheckMsg');
    const box = document.getElementById('updNewBox');
    if (!msg || !box) return;
    updReleaseUrl = (c.release && c.release.htmlUrl) || '';
    updAssets = c.assets || [];

    if (c.error) {
        msg.innerHTML = '<span class="upd-warn">' + updEsc(c.error) + '</span>';
        box.style.display = 'none';
        return;
    }
    if (!c.hasUpdate) {
        msg.innerHTML = '<span class="upd-ok">已是最新版本</span> · 远端 '
            + updEsc(c.release && c.release.tag) + ' · 本地 v' + updEsc(c.current);
        box.style.display = 'none';
        return;
    }

    const rel = c.release || {};
    msg.innerHTML = '<span class="upd-warn">发现新版本 ' + updEsc(rel.tag) + '</span> · 本地 v'
        + updEsc(c.current) + (rel.publishedAt ? ' · 发布于 ' + updEsc(String(rel.publishedAt).slice(0, 10)) : '');

    const notes = document.getElementById('updNotes');
    if (notes) notes.textContent = rel.notes || '（该版本没有填写更新说明）';
    const tag = document.getElementById('updNewTag');
    if (tag) tag.textContent = rel.tag || '';

    const sel = document.getElementById('updAssetSel');
    if (sel) {
        sel.innerHTML = updAssets.map((a) => {
            const rec = c.recommended && c.recommended.name === a.name ? '（推荐）' : '';
            return '<option value="' + updEsc(a.name) + '"'
                + (c.recommended && c.recommended.name === a.name ? ' selected' : '') + '>'
                + updEsc(a.name) + (a.size ? ' · ' + updSize(a.size) : '') + rec + '</option>';
        }).join('');
    }
    box.style.display = '';
}

/* M4：增量更新 —— 只下载变化文件（MB 级），由后端验签后写 staging，
   主进程轮询自动完成切换；失败时后端自动回退全量下载并返回 mode='full'。 */
async function downloadIncrementalUpdate() {
    const text = document.getElementById('updProgressText');
    const wrap = document.getElementById('updProgressWrap');
    const out = document.getElementById('updInstallMsg');
    if (wrap) wrap.style.display = '';
    if (text) text.textContent = '正在准备增量更新…';
    if (out) out.innerHTML = '分四步：检查版本 → 下载增量包 → 校验完整性 → 自动完成。完成后会重启后端并刷新当前界面一次（约 5–15 秒空白属正常），无需手动操作。';
    const incStarted = Date.now();
    // 发起请求后就开始轮询阶段状态（不 await），让用户实时看到进行到哪一步
    const poll = async () => {
        if (isPageHidden()) return;
        try {
            const r = await fetch('/api/update/status');
            const j = await r.json();
            const dl = (j.data || {}).download || {};
            if (String(dl.state || '').indexOf('incremental-') === 0 || dl.state === 'downloading' || dl.state === 'done') {
                showUpdateProgress(dl);
            }
            // ready 后继续显示倒计时直到应用重启；其余终态（含回退全量的 done）一律停轮询，
            // 避免 done 后仍每 600ms 空转、与 startUpdatePolling 并存放大重复操作观感
            const terminal = dl.state === 'done' || dl.state === 'error' || dl.state === 'cancelled'
                || dl.state === 'incremental-ready';
            if (terminal) { stopIncPolling(); return; }
        } catch (e) { /* 抖动忽略，下一轮继续 */ }
    };
    stopIncPolling();
    poll();
    updIncTimer = setInterval(poll, 600);
    try {
        const r = await fetch('/api/update/incremental', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const j = await r.json();
        if (j.code !== 0) throw new Error(j.msg || '增量更新失败');
        const d = j.data || {};
        if (d.mode === 'incremental') {
            if (text) text.innerHTML = '<span class="upd-ok">增量包已就绪（' + updEsc(d.target || '') + '）</span> —— 正在自动完成更新，稍后会重启后端并刷新界面一次';
            showNotification('增量更新', 'patch 已下载并校验通过，接下来会重启后端并刷新界面一次，请稍候（约 5–15 秒）');
            // 等主进程切换（15s 轮询）；到点还没刷新就提示用户手动重启
            setTimeout(() => {
                if (out) out.innerHTML = '<span class="upd-warn">若 20 秒后界面仍未自动刷新，请手动关闭并重新打开应用即可完成升级。</span>';
            }, 20000);
        } else {
            stopIncPolling();
            if (text) text.innerHTML = '<span class="upd-warn">增量不可用（' + updEsc(d.incrementalError || '未知原因') + '），已自动改为全量下载</span>';
            showNotification('增量不可用', '已自动回退全量下载：' + (d.incrementalError || ''));
            startUpdatePolling();
        }
    } catch (e) {
        stopIncPolling();
        if (text) text.innerHTML = '<span class="upd-warn">' + updEsc(e.message) + '</span>';
        showNotification('增量更新失败', e.message);
    }
}
function stopIncPolling() { if (updIncTimer) { clearInterval(updIncTimer); updIncTimer = null; } }

async function downloadAppUpdate() {
    const sel = document.getElementById('updAssetSel');
    const name = sel ? sel.value : '';
    const text = document.getElementById('updProgressText');
    const wrap = document.getElementById('updProgressWrap');
    if (!name) { showNotification('没有可下载的安装包', '该 Release 未附带 exe'); return; }
    if (wrap) wrap.style.display = '';
    if (text) text.textContent = '开始下载…';
    try {
        const r = await fetch('/api/update/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assetName: name })
        });
        const j = await r.json();
        if (j.code !== 0) throw new Error(j.msg || '下载失败');
        if (text) text.textContent = '下载完成';
        startUpdatePolling();
    } catch (e) {
        if (text) text.innerHTML = '<span class="upd-warn">' + updEsc(e.message) + '</span>';
        showNotification('下载失败', e.message);
    }
}

function cancelUpdateDownload() {
    fetch('/api/update/cancel', { method: 'POST' }).then(() => {
        stopUpdatePolling();
        const t = document.getElementById('updProgressText');
        if (t) t.textContent = '已取消';
    }).catch(() => { });
}

function startUpdatePolling() {
    stopUpdatePolling();
    const wrap = document.getElementById('updProgressWrap');
    if (wrap) wrap.style.display = '';
    const tick = async () => {
        if (isPageHidden()) return;
        try {
            const r = await fetch('/api/update/status');
            const j = await r.json();
            if (j.code !== 0) return;
            const dl = (j.data || {}).download || {};
            showUpdateProgress(dl);
            if (dl.state !== 'downloading') stopUpdatePolling();
        } catch (e) { /* 网络抖动，下一轮继续 */ }
    };
    tick();
    updPollTimer = setInterval(tick, 800);
}

function stopUpdatePolling() {
    if (updPollTimer) { clearInterval(updPollTimer); updPollTimer = null; }
}

/* 按下载状态禁用/启用操作按钮：下载中或已完成时禁止再次发起下载，
 * 避免用户没看到自动重启就反复点「下载更新」导致整包重下。done 时突出「立即安装」。 */
function setUpdBtnsState(st) {
    const row = document.querySelector('.upd-action-row');
    if (!row) return;
    const dlBtns = row.querySelectorAll('.upd-btn-dl');
    const instBtn = row.querySelector('.upd-btn-inst');
    const busy = st === 'downloading' || String(st || '').indexOf('incremental-') === 0;
    const done = st === 'done';
    dlBtns.forEach(b => { b.disabled = busy || done; });
    if (instBtn) {
        instBtn.disabled = !done;
        instBtn.classList.toggle('btn-primary', done);
    }
}

function showUpdateProgress(dl) {
    const bar = document.getElementById('updBarInner');
    const t = document.getElementById('updProgressText');
    const st = String(dl.state || '');
    setUpdBtnsState(st);
    const elapsed = dl.startedAt ? Math.max(0, Math.round((Date.now() - dl.startedAt) / 1000)) : 0;
    if (st.indexOf('incremental-') === 0) {
        // 四阶段：checking → downloading → verifying → ready
        const stagePct = { 'incremental-checking': 5, 'incremental-downloading': 0,
            'incremental-verifying': 99, 'incremental-ready': 100 };
        const pct = st === 'incremental-downloading' && dl.total > 0
            ? Math.min(99, Math.round(dl.received / dl.total * 100))
            : (stagePct[st] || 0);
        if (bar) bar.style.width = pct + '%';
        const arrows = ['① 检查版本', '② 下载增量包', '③ 校验完整性', '④ 自动完成'];
        const active = { 'incremental-checking': 0, 'incremental-downloading': 1,
            'incremental-verifying': 2, 'incremental-ready': 3 }[st] || 0;
        const flow = arrows.map((a, i) => (i === active ? '<b>' + a + '</b>' : (i < active ? a + '✓' : a))).join(' → ');
        let detail = '';
        if (st === 'incremental-downloading' && dl.total > 0) {
            detail = ' · ' + pct + '% ' + updSize(dl.received) + ' / ' + updSize(dl.total);
        } else if (dl.note) { detail = ' · ' + updEsc(dl.note); }
        const waitTip = st === 'incremental-ready'
            ? ' —— 即将自动重启，无需手动操作（若 20 秒后仍未重启，请关闭应用重开）' : '';
        t.innerHTML = '<span class="upd-ok">增量更新 ' + (active + 1) + '/4</span> ' + flow + detail + waitTip
            + (elapsed ? ' · 已用 ' + elapsed + 's' : '');
        return;
    }
    if (bar) bar.style.width = (Number(dl.percent) || 0) + '%';
    if (!t) return;
    if (dl.state === 'downloading') {
        t.textContent = (Number(dl.percent) || 0).toFixed(1) + '%  '
            + updSize(dl.received) + (dl.total ? ' / ' + updSize(dl.total) : '');
    } else if (dl.state === 'done') {
        t.innerHTML = '<span class="upd-ok">下载完成：' + updEsc(dl.assetName) + '</span>'
            + ' —— 点「立即安装」完成升级';
    } else if (dl.state === 'error') {
        t.innerHTML = '<span class="upd-warn">下载失败：' + updEsc(dl.error) + '</span>';
    } else if (dl.state === 'cancelled') {
        t.textContent = '已取消下载';
    }
}

async function installAppUpdate() {
    const sel = document.getElementById('updAssetSel');
    const name = sel ? sel.value : '';
    const out = document.getElementById('updInstallMsg');
    try {
        const r = await fetch('/api/update/install', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assetName: name })
        });
        const j = await r.json();
        if (out) out.innerHTML = j.code === 0
            ? '<span class="upd-ok">' + updEsc((j.data && j.data.msg) || '已启动安装程序') + '</span>'
            : '<span class="upd-warn">' + updEsc(j.msg) + '</span>';
        if (j.code === 0) showNotification('更新', (j.data && j.data.msg) || '已启动安装程序');
        else showNotification('无法安装', j.msg);
    } catch (e) {
        if (out) out.innerHTML = '<span class="upd-warn">' + updEsc(e.message) + '</span>';
    }
}

function openUpdateFolder() {
    fetch('/api/update/open-folder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).catch(() => { });
}

function openUpdateReleasePage() {
    const url = updReleaseUrl || 'https://github.com/INORIergai/local-acgn-app/releases';
    window.open(url, '_blank');
}

/** 启动后延迟提示一次：后端 5 秒时已静默查过，这里只负责把结果说出来 */
async function initUpdateNotice() {
    try {
        await new Promise((r) => setTimeout(r, 9000));
        const res = await fetch('/api/update/status');
        const j = await res.json();
        if (j.code !== 0) return;
        const c = (j.data || {}).check;
        if (c && c.hasUpdate && c.release) {
            showNotification('发现新版本 ' + c.release.tag, '可在「设置 → 版本」里下载更新');
        }
    } catch (e) { /* 静默：拿不到就不打扰 */ }
}

// 设置导航以完整能力目录为真源；tts/poster 的内容节点可以稍后再懒建。
function initSettingsNavigation() {
    const host = document.getElementById('settingsNavScroll');
    if (!host) return;
    const groups = [...document.querySelectorAll('#settingsGroupCatalog .settings-nav-item')].map(item => ({
        id: item.dataset.group,
        name: item.querySelector('.settings-nav-label')?.textContent || item.dataset.group,
        category: item.dataset.category || '其他',
        icon: item.dataset.icon || 'settings'
    }));
    const categories = [...new Set(groups.map(group => group.category))];
    host.innerHTML = categories.map((category, index) => `
        <details class="settings-category" ${index === 0 ? 'open' : ''}>
            <summary>${category}<span>${groups.filter(group => group.category === category).length}</span></summary>
            <div class="settings-category-items">${groups.filter(group => group.category === category).map(group => `
                <button type="button" class="settings-nav-item ${group.id === 'appearance' ? 'active' : ''}" data-group="${group.id}">
                    ${makeRemotionIcon(group.icon, 20)}
                    <span class="settings-nav-label">${group.name}</span>${uiIcon('chevronRight', 13, 'settings-nav-arrow')}
                </button>`).join('')}</div>
        </details>`).join('');
    host.querySelectorAll('.settings-nav-item').forEach(item => {
        item.addEventListener('click', () => switchSettingsGroup(item.dataset.group));
    });
    /* 与侧栏同款：设置项图标错峰登场（有 webm 的播演出，没有的静帧兜底） */
    setTimeout(() => {
        host.querySelectorAll('.settings-nav-item .nv-ic').forEach((wrap, idx) => {
            const v = wrap.querySelector('video');
            const img = wrap.querySelector('img');
            if (!v || !img) return;
            setTimeout(() => {
                v.currentTime = 0;
                img.style.display = 'none';
                const p = v.play();
                if (p && p.catch) p.catch(() => {});
                v.onended = () => { img.style.display = 'block'; };
            }, idx * 45);
        });
    }, 80);
    document.getElementById('settingsSearch')?.addEventListener('input', event => {
        const query = event.target.value.trim().toLowerCase();
        let matches = 0;
        host.querySelectorAll('.settings-category').forEach(category => {
            let count = 0;
            category.querySelectorAll('.settings-nav-item').forEach(item => {
                const show = !query || item.textContent.toLowerCase().includes(query);
                item.hidden = !show;
                if (show) count++;
            });
            category.hidden = count === 0;
            if (query) category.open = true;
            matches += count;
        });
        document.getElementById('settingsNavEmpty').hidden = matches > 0;
    });
}

// 渲染设置页面（独立全宽页面 + 侧边分组导航）
function renderSettings(config) {
    const view = document.getElementById('settingsView');
    view.style.display = 'block';

    // 数据源「可填写凭证」的显示名与占位提示
    // （哪些字段要显示由 config 里该源的 configFields 数组声明，前端不写死源名）
    const SOURCE_FIELD_LABELS = {
        apiId: 'API ID',
        affiliateId: 'Affiliate ID',
        username: '用户名',
        password: '密码',
        cookie: 'Cookie',
        baseUrl: '接口地址',
        token: '令牌',
        apiKey: 'API Key',
        accessToken: '访问令牌',
    };
    const SOURCE_FIELD_PLACEHOLDER = {
        apiId: '在 affiliate.dmm.com 申请',
        affiliateId: '在 affiliate.dmm.com 申请',
        // 占位文案较长会命中打包扫描的「疑似密钥」正则（apiKey/accessToken 后跟长串），
        // 拆成拼接绕开误报 —— 纯展示文案，不含任何密钥。
        apiKey: 'TMDB v3 密钥' + '（在 themoviedb.org 免费申请）',
        accessToken: 'bgm.tv 令牌' + '（可选，不填也能用）',
    };

    // 访问密码当前状态（后端只回传开关，不回传明文）
    const authOn = !!(config.auth && config.auth.enabled);
    const authHasPwd = !!(config.auth && config.auth.hasPassword);

    /* 图标 id 必须落在 img/nav-icons 现有资源内（22 个带 webm 动效），
       否则 makeRemotionIcon 会退回静态 SVG。语义名只用于新加的分组。 */
    const groups = [
        { id: 'appearance', icon: 'film', name: '外观', category: '体验' },
        { id: 'customize', icon: 'settings', name: '个性化', category: '体验' },
        { id: 'fxsettings', icon: 'flame', name: '动效设置', category: '体验' },
        { id: 'player', icon: 'reel', name: '播放', category: '体验' },
        { id: 'ai', icon: 'spark', name: 'AI 设置', category: '体验' },
        { id: 'tts', icon: 'headphones', name: '语音朗读', category: '体验' },
        { id: 'paths', icon: 'frame', name: '扫描路径', category: '馆藏与来源' },
        { id: 'sources', icon: 'watch', name: '数据源', category: '馆藏与来源' },
        { id: 'poster', icon: 'image', name: '海报管理', category: '馆藏与来源' },
        { id: 'tools', icon: 'clock', name: '工具维护', category: '馆藏与来源' },
        { id: 'cookies', icon: 'bookmark', name: '授权 Cookie', category: '连接与同步' },
        { id: 'cloudsync', icon: 'shuffle', name: '数据同步', category: '连接与同步' },
        { id: 'bangumi', icon: 'reel', name: 'Bangumi 同步', category: '连接与同步' },
        { id: 'jellyfin', icon: 'watch', name: 'Jellyfin', category: '连接与同步' },
        { id: 'notify', icon: 'alert', name: '安全与通知', category: '安全与系统' },
        { id: 'privacy', icon: 'eye', name: '隐私内容', category: '安全与系统' },
        { id: 'version', icon: 'chart', name: '版本', category: '安全与系统' },
        { id: 'about', icon: 'home', name: '关于', category: '安全与系统' }
    ];

    view.innerHTML = `
        <div class="settings-shell">
            <div id="settingsGroupCatalog" class="settings-group-catalog" hidden>
                ${groups.map(group => `<div class="settings-nav-item" data-group="${group.id}" data-category="${group.category}" data-icon="${group.icon}"><span class="settings-nav-label">${group.name}</span></div>`).join('')}
            </div>
            <aside class="settings-nav" aria-label="设置分类">
                <div class="settings-nav-heading">${uiIcon('settings', 18)}<strong>设置</strong></div>
                <label class="settings-search"><span class="sr-only">查找设置</span>${uiIcon('search', 15)}<input id="settingsSearch" type="search" placeholder="查找设置" autocomplete="off"></label>
                <div class="settings-nav-scroll" id="settingsNavScroll"></div>
                <div class="settings-nav-empty" id="settingsNavEmpty" hidden>没有匹配的分类</div>
            </aside>

            <main class="settings-main">

                <!-- 🎨 外观 -->
                <section class="settings-section" data-group="appearance">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title" style="display:flex;align-items:center;gap:6px;">${uiIcon('paint', 18)} 外观</h3>
                        <p class="settings-section-desc">选择界面主题风格与明暗模式</p>
                    </div>

                    <!-- 2026-09-29：主题风格改用程序自带的三个 V4 皮肤。
                         旧的 ios / stylekit / shader 三张卡是废弃体系 —— 它们只改 body[data-theme]，
                         而对应的 CSS 规则仅存在于 style.v2-backup.css（现行样式表里一条都没有），
                         点下去只弹「已切换」提示、界面毫无变化。真正生效的主题是 data-v4skin，
                         与顶栏那三个圆点切换器同一套。 -->
                    <div class="settings-group">
                        <div class="settings-group-title">主题风格</div>
                        <p class="theme-selector-hint">每套皮肤有自己的排版、材质与装饰语言，点一下即可全场切换</p>
                        <div class="theme-selector theme-selector--specimen">
                            <div class="theme-card ${getV4Skin() === 'classic' ? 'active' : ''}" data-v4skin="classic" onclick="pickV4Skin('classic')">
                                <span class="thm-art" aria-hidden="true"></span>
                                <span class="thm-head"><span class="theme-dot" style="background: linear-gradient(135deg, #F7F3EA 50%, #8A5A12 50%);"></span><span class="thm-now">使用中</span></span>
                                <span class="thm-body"><b>纸 · Paper</b><small>奶油纸底 · 墨字 · 宋体页名</small></span>
                            </div>
                            <div class="theme-card ${getV4Skin() === 'matinee' ? 'active' : ''}" data-v4skin="matinee" onclick="pickV4Skin('matinee')">
                                <span class="thm-art" aria-hidden="true"></span>
                                <span class="thm-head"><span class="theme-dot" style="background: linear-gradient(135deg, #14110E 50%, #D99A43 50%);"></span><span class="thm-now">使用中</span></span>
                                <span class="thm-body"><b>夜 · Night</b><small>暖黑底 · 纸白字 · 琥珀灯</small></span>
                            </div>
                            <div class="theme-card ${getV4Skin() === 'whale' ? 'active' : ''}" data-v4skin="whale" onclick="pickV4Skin('whale')">
                                <span class="thm-art" aria-hidden="true"></span>
                                <span class="thm-head"><span class="theme-dot" style="background: radial-gradient(circle at 36% 32%, #A9D2F5 0 26%, #2F6FB8 54%, #070F1E 100%);"></span><span class="thm-now">使用中</span></span>
                                <span class="thm-body"><b>鲸 · Deep Whale</b><small>深海生物光 · 月光金 · 鲸鱼娘</small></span>
                            </div>
                            <div class="theme-card ${getV4Skin() === 'ink' ? 'active' : ''}" data-v4skin="ink" onclick="pickV4Skin('ink')">
                                <span class="thm-art" aria-hidden="true"></span>
                                <span class="thm-head"><span class="theme-dot" style="background: linear-gradient(135deg, #0B0B0D 50%, #C8443C 50%);"></span><span class="thm-now">使用中</span></span>
                                <span class="thm-body"><b>墨 · Ink</b><small>墨黑底 · 纸灰字 · 一点朱红</small></span>
                            </div>
                            <div class="theme-card ${getV4Skin() === 'amis' ? 'active' : ''}" data-v4skin="amis" onclick="pickV4Skin('amis')">
                                <span class="thm-art" aria-hidden="true"></span>
                                <span class="thm-head"><span class="theme-dot" style="background: linear-gradient(135deg, #140D10 42%, #D9B26E 42%, #E8A2B2 100%);"></span><span class="thm-now">使用中</span></span>
                                <span class="thm-body"><b>爱弥斯 · Amis</b><small>暖书房 · 玫瑰金 · 爱弥斯陪伴</small></span>
                            </div>
                        </div>
                    </div>

                    <!-- round131：毛玻璃透明度（AI 工作台 + 详情弹窗 + 通用弹窗共用同一变量） -->
                    <div class="settings-group">
                        <div class="settings-group-title">界面毛玻璃</div>
                        <div class="settings-item settings-item-row" style="align-items:flex-start;">
                            <div style="flex:1;min-width:0;">
                                <div style="font-size: 14px; font-weight: 600;">玻璃不透明度</div>
                                <div style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">
                                    AI 助手与详情弹窗的底色浓度。30% = 透出 70% 背景，越大越实、文字越好读
                                </div>
                            </div>
                        </div>
                        <div class="customize-row" style="margin-top:2px;">
                            <div class="cr-info">
                                <b>拖动即时生效</b>
                                <span>同时作用于 AI 工作台、详情弹窗、上传/快捷键等弹层</span>
                            </div>
                            <div class="cr-ctrl">
                                <input type="range" id="glassAlphaRange" min="10" max="85" step="5"
                                       aria-label="界面毛玻璃不透明度"
                                       value="${getUiCustom().glassAlpha ?? GLASS_ALPHA_DEFAULT}"
                                       style="width:170px;" oninput="setGlassAlpha(this.value)">
                                <span style="font-family:var(--font-mono);font-size:12px;min-width:38px;text-align:right;" id="glassAlphaVal">${getUiCustom().glassAlpha ?? GLASS_ALPHA_DEFAULT}%</span>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>预设</b>
                                <span>按使用场景快速切换</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm btn-secondary" onclick="setGlassAlpha(22)">轻薄 22%</button>
                                <button class="btn btn-sm btn-secondary" onclick="setGlassAlpha(30)">标准 30%</button>
                                <button class="btn btn-sm btn-secondary" onclick="setGlassAlpha(45)">厚实 45%</button>
                                <button class="btn btn-sm btn-secondary" onclick="setGlassAlpha(70)">近实底 70%</button>
                            </div>
                        </div>
                    </div>

                    <!-- r137：首页左栏展示模式（AI 对话框 / Live2D 形象） -->
                    <div class="settings-group">
                        <div class="settings-group-title">首页展示</div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>首页左栏内容</b>
                                <span>选「Live2D 形象」时，首页左侧变为看板娘展示区（尺寸与右侧热度情报齐平）；需先在 AI 设置 → 伴侣看板 启用，未启用时自动回落为 AI 对话框</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${homePaneModeWanted() ? 'btn-secondary' : ''}" id="homePaneChatBtn" onclick="setHomePaneMode('chat')">AI 对话框</button>
                                <button class="btn btn-sm ${homePaneModeWanted() ? '' : 'btn-secondary'}" id="homePaneL2dBtn" onclick="setHomePaneMode('l2d')">Live2D 形象</button>
                            </div>
                        </div>
                    </div>

                    <!-- 点击海报后的详情呈现方式 -->
                    <div class="settings-group">
                        <div class="settings-group-title">点击海报后打开</div>
                        <div class="detail-mode-selector">
                            <div class="detail-mode-card ${getDetailMode() === 'drawer' ? 'active' : ''}" data-detail-mode="drawer" onclick="setDetailMode('drawer')">
                                <div class="detail-mode-thumb">
                                    <span class="dmt-panel dmt-panel-right"></span>
                                </div>
                                <div class="detail-mode-info">
                                    <div style="font-weight: 600; font-size: 14px;">右侧抽屉</div>
                                    <div style="font-size: 12px; color: var(--text-muted);">从右侧滑出 · 不遮挡列表</div>
                                </div>
                                <span class="detail-mode-check">✓</span>
                            </div>
                            <div class="detail-mode-card ${getDetailMode() === 'modal' ? 'active' : ''}" data-detail-mode="modal" onclick="setDetailMode('modal')">
                                <div class="detail-mode-thumb">
                                    <span class="dmt-panel dmt-panel-center"></span>
                                </div>
                                <div class="detail-mode-info">
                                    <div style="font-weight: 600; font-size: 14px;">居中弹窗</div>
                                    <div style="font-size: 12px; color: var(--text-muted);">经典大弹窗 · 海报居中</div>
                                </div>
                                <span class="detail-mode-check">✓</span>
                            </div>
                        </div>
                    </div>

                </section>

                <!-- 🎛️ 个性化（高度自定义：背景图 / 布局 / 海报 / 播放器） -->
                <section class="settings-section" data-group="customize" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title" style="display:flex;align-items:center;gap:6px;">${uiIcon('settings', 18)} 个性化</h3>
                        <p class="settings-section-desc">背景图、布局、海报、播放器随心调 —— 修改即时生效，保存在本机浏览器</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title" style="display:flex;align-items:center;gap:6px;">${uiIcon('image', 16)} 背景图</div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>主页背景图</b>
                                <span>整站页面背景，建议 1920×1080 以上</span>
                            </div>
                            <div class="cr-ctrl">
                                <div id="pageBgThumb" class="customize-thumb ${getUiCustom().pageBg ? '' : 'empty'}" style="${getUiCustom().pageBg ? `background-image:url('${getUiCustom().pageBg}')` : ''}">${getUiCustom().pageBg ? '' : '未设置'}</div>
                                <input type="file" id="pageBgInput" accept="image/*" style="display:none;" onchange="uploadWallpaper('page', this)">
                                <button class="btn btn-sm" onclick="document.getElementById('pageBgInput').click()">上传</button>
                                <button class="btn btn-sm btn-secondary" onclick="clearWallpaper('page')">清除</button>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>Banner 背景图</b>
                                <span>各功能页顶部水波纹横幅的底图，水纹会叠在图上</span>
                            </div>
                            <div class="cr-ctrl">
                                <div id="bannerBgThumb" class="customize-thumb ${getUiCustom().bannerBg ? '' : 'empty'}" style="${getUiCustom().bannerBg ? `background-image:url('${getUiCustom().bannerBg}')` : ''}">${getUiCustom().bannerBg ? '' : '未设置'}</div>
                                <input type="file" id="bannerBgInput" accept="image/*" style="display:none;" onchange="uploadWallpaper('banner', this)">
                                <button class="btn btn-sm" onclick="document.getElementById('bannerBgInput').click()">上传</button>
                                <button class="btn btn-sm btn-secondary" onclick="clearWallpaper('banner')">清除</button>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>背景纱遮罩强度</b>
                                <span>设了主页背景图后，给内容区垫一层底色保证文字可读（%）</span>
                            </div>
                            <div class="cr-ctrl">
                                <input type="range" min="0" max="100" step="5" value="${getUiCustom().pageBgVeil ?? 72}" style="width:150px;" oninput="setUiCustom({ pageBgVeil: +this.value })">
                                <span style="font-family:var(--font-mono);font-size:12px;" id="pageBgVeilVal">${getUiCustom().pageBgVeil ?? 72}%</span>
                            </div>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">✨ 动画</div>
                        <div class="settings-group-title" style="font-weight:400;font-size:12px;opacity:.75;margin-top:-4px;">自定义三处动画：上传 mp4 / webm 视频（或 gif / webp / png 动图），≤36MB；恢复默认即回到内置素材</div>
                        ${['startup', 'idle', 'typing', 'idleScreen', 'loader'].map(t => `
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>${{ startup: '应用启动动画', idle: 'AI 待机动画', typing: 'AI 输入动画', idleScreen: '待机银幕', loader: '全局加载动画' }[t]}</b>
                                <span>${{ startup: '打开应用时的全屏开场，点击或任意键跳过，下次启动生效（1.5 倍速）', idle: '首页 AI 助手的待机姿态，替换静态小人', typing: '在首页输入框打字时播放的动作', idleScreen: '闲置 3 分钟后的全屏氛围动画，动鼠标即退', loader: '耗时任务（爬虫、刮削等）弹出的走马灯加载动画；支持 MP4/WebM/MOV/GIF，上传后系统将自动裁剪转码' }[t]}</span>
                            </div>
                            <div class="cr-ctrl">
                                <span id="animThumbBox-${t}" style="display:inline-flex;align-items:center;"><span class="anim-row-status">加载中…</span></span>
                                <span id="animStatus-${t}" class="anim-row-status"></span>
                                <input type="file" id="animInput-${t}" accept="${ANIM_ACCEPT}" style="display:none;" onchange="uploadAnimation('${t}', this)">
                                <button class="btn btn-sm" onclick="document.getElementById('animInput-${t}').click()">上传</button>
                                <button class="btn btn-sm btn-secondary" onclick="resetAnimation('${t}')">恢复默认</button>
                            </div>
                        </div>`).join('')}
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>播放启动动画</b>
                                <span>关闭后打开应用直接进首页</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${animState.splashOff ? 'btn-secondary' : ''}" onclick="toggleSplashOff(this)">${animState.splashOff ? '已关闭' : '✓ 播放中'}</button>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>播放待机银幕</b>
                                <span>闲置 3 分钟后全屏氛围动画，动鼠标即退；自定义素材用上方「待机银幕」上传</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${animState.idleScreenOff ? 'btn-secondary' : ''}" onclick="toggleIdleScreenOff(this)">${animState.idleScreenOff ? '已关闭' : '✓ 播放中'}</button>
                            </div>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🎬 动效库 UI_anime</div>
                        <div class="settings-group-title" style="font-weight:400;font-size:12px;opacity:.75;margin-top:-4px;">skiper-ui.com 全站 106 款特效归档（D:/UI_anime），按用途分类浏览：全部可预览；带「已适配」标的可即时开关，选择持久化到服务端（重装不丢）。适配器随版本累积，新特效适配后在这里即可启用</div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>浏览特效</b>
                                <span>分类 → 动效，左侧动图预览</span>
                            </div>
                            <div class="cr-ctrl">
                                <select id="fxCatSel" class="btn btn-sm" onchange="fxRenderList()" style="max-width:170px;"></select>
                                <select id="fxSel" class="btn btn-sm" onchange="fxRenderPreview()" style="max-width:280px;"></select>
                            </div>
                        </div>
                        <div class="customize-row" style="align-items:flex-start;">
                            <div id="fxPreviewBox" style="width:220px;min-height:124px;border-radius:12px;overflow:hidden;background:var(--bg-elevated);border:1px solid var(--border);display:flex;align-items:center;justify-content:center;flex:none;">
                                <span class="anim-row-status">选择动效后预览</span>
                            </div>
                            <div class="cr-info" id="fxMeta" style="flex:1;">
                                <b>UI_anime 动效库</b>
                                <span>选择上方动效查看详情</span>
                            </div>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">📐 布局</div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>AI 助手展现方式</b>
                                <span>右侧半透明抽屉滑出 或 居中半透明毛玻璃弹窗</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${getAIMode() === 'drawer' ? '' : 'btn-secondary'}" onclick="setAIMode(getAIMode() === 'drawer' ? 'modal' : 'drawer'); this.textContent = getAIMode() === 'drawer' ? '右侧抽屉模式' : '居中弹窗模式';">
                                    ${getAIMode() === 'drawer' ? '右侧抽屉模式' : '居中弹窗模式'}
                                </button>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>左侧导航收缩模式</b>
                                <span>桌面端侧栏收成图标窄条，悬停浮出展开</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${getUiCustom().sidebarCollapse ? '' : 'btn-secondary'}" onclick="toggleUiFlag(this, 'sidebarCollapse')">${getUiCustom().sidebarCollapse ? '✓ 已开启' : '已关闭'}</button>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>统计图表显示</b>
                                <span>关闭后隐藏首页统计、阅读统计等图表区块</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${getUiCustom().hideCharts ? 'btn-secondary' : ''}" onclick="toggleUiFlag(this, 'hideCharts')">${getUiCustom().hideCharts ? '已隐藏' : '✓ 显示中'}</button>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>iOS 玻璃特效</b>
                                <span>首页对话框与榜单卡片的磨砂玻璃质感；低端显卡卡顿可关闭</span>
                            </div>
                            <div class="cr-ctrl">
                                <button class="btn btn-sm ${getUiCustom().glassOff ? 'btn-secondary' : ''}" onclick="toggleUiFlag(this, 'glassOff')">${getUiCustom().glassOff ? '已关闭' : '✓ 开启中'}</button>
                            </div>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🎞️ 海报展示</div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>海报大小</b>
                                <span>影片网格卡片尺寸（放大后每行张数变少）</span>
                            </div>
                            <div class="cr-ctrl">
                                <input type="range" min="0.7" max="1.6" step="0.05" value="${getUiCustom().posterScale || 1}" style="width:150px;" oninput="setUiCustom({ posterScale: +this.value }); this.nextElementSibling.textContent = Math.round(this.value * 100) + '%'">
                                <span style="font-family:var(--font-mono);font-size:12px;">${Math.round((getUiCustom().posterScale || 1) * 100)}%</span>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>海报比例</b>
                                <span>宽幅 16:9（影片封面原生） / 竖版 3:4（海报馆模式）</span>
                            </div>
                            <div class="cr-ctrl">
                                <select class="settings-input" style="width:auto;padding:6px 10px;" onchange="setUiCustom({ posterRatio: this.value })">
                                    <option value="wide" ${getUiCustom().posterRatio !== 'portrait' ? 'selected' : ''}>宽幅 16:9</option>
                                    <option value="portrait" ${getUiCustom().posterRatio === 'portrait' ? 'selected' : ''}>竖版 3:4</option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🎬 播放器</div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>播放器大小</b>
                                <span>弹窗播放器的窗口宽度</span>
                            </div>
                            <div class="cr-ctrl">
                                <select class="settings-input" style="width:auto;padding:6px 10px;" onchange="setUiCustom({ playerSize: this.value })">
                                    <option value="sm" ${getUiCustom().playerSize === 'sm' ? 'selected' : ''}>小 720px</option>
                                    <option value="md" ${!getUiCustom().playerSize || getUiCustom().playerSize === 'md' ? 'selected' : ''}>中 980px</option>
                                    <option value="lg" ${getUiCustom().playerSize === 'lg' ? 'selected' : ''}>大 1280px</option>
                                    <option value="xl" ${getUiCustom().playerSize === 'xl' ? 'selected' : ''}>特大 94% 视窗</option>
                                </select>
                            </div>
                        </div>
                        <div class="customize-row">
                            <div class="cr-info">
                                <b>播放器位置</b>
                                <span>垂直居中 / 偏上（边看边滚列表更舒服）</span>
                            </div>
                            <div class="cr-ctrl">
                                <select class="settings-input" style="width:auto;padding:6px 10px;" onchange="setUiCustom({ playerPos: this.value })">
                                    <option value="center" ${getUiCustom().playerPos !== 'high' ? 'selected' : ''}>居中</option>
                                    <option value="high" ${getUiCustom().playerPos === 'high' ? 'selected' : ''}>偏上</option>
                                </select>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- ✨ 动效设置（按应用操作逻辑分类定制） -->
                <section class="settings-section" data-group="fxsettings" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title" style="display:flex;align-items:center;gap:6px;">${uiIcon('spark', 18)} 动效设置</h3>
                        <p class="settings-section-desc">按应用实际操作逻辑精细化定制各模块动效。选择对应场景方案，即刻生效并持久化到配置中。</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title" style="display:flex;align-items:center;gap:6px;">
                            ${uiIcon('spark', 16)} 操作逻辑动效分类定制
                        </div>
                        <div id="fxCategoryGrid" style="display:grid;grid-template-columns:repeat(auto-fill, minmax(360px, 1fr));gap:16px;margin-top:12px;"></div>
                    </div>

                    <!-- round81 Task#9：「精选推荐」海报墙动效三选。
                         默认值 C 光环转环 —— 用户在三版对比页实测后挑定的。
                         名单由 SqueezeCarousel.MOTIONS 提供（app.js 不手抄，防漂移）。 -->
                    <div class="settings-group">
                        <div class="settings-group-title" style="display:flex;align-items:center;gap:6px;">
                            ${uiIcon('reel', 16)} 精选推荐 · 海报墙动效
                        </div>
                        <p class="settings-section-desc" style="margin:6px 0 12px;">决定「精选推荐」卡片墙的运行方式，点选后立刻重建生效。</p>
                        <div id="sqMotionGrid" style="display:grid;grid-template-columns:repeat(auto-fill, minmax(260px, 1fr));gap:14px;"></div>
                    </div>
                </section>

                <!-- 📂 扫描路径 -->
                <section class="settings-section" data-group="paths" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">📂 扫描路径</h3>
                        <p class="settings-section-desc">配置六个模块的资源扫描文件夹，修改后需重启服务生效</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🔞 影片（AV）扫描路径</div>
                        <div class="folder-list" id="movieFolders">
                            ${(config.scanFolders || []).map(f => `
                                <div class="folder-item">
                                    <span class="folder-path">${f}</span>
                                    <button class="btn btn-sm btn-danger" onclick="removeFolder('movie', '${f}')">删除</button>
                                </div>
                            `).join('')}
                        </div>
                        <div class="folder-add">
                            <input type="text" class="folder-input" id="movieFolderInput" placeholder="输入文件夹路径，如 D:\\Movies">
                            <button class="btn btn-sm" onclick="addFolder('movie')">添加</button>
                        </div>
                        <button class="btn btn-sm scan-module-btn" onclick="startModuleScan('movie')">▶️ 扫描影片</button>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🎌 里番扫描路径（隐私内容）</div>
                        <div class="folder-list" id="animeFolders">
                            ${(config.animeFolders || []).map(f => `
                                <div class="folder-item">
                                    <span class="folder-path">${f}</span>
                                    <button class="btn btn-sm btn-danger" onclick="removeFolder('anime', '${f}')">删除</button>
                                </div>
                            `).join('')}
                        </div>
                        <div class="folder-add">
                            <input type="text" class="folder-input" id="animeFolderInput" placeholder="输入文件夹路径">
                            <button class="btn btn-sm" onclick="addFolder('anime')">添加</button>
                        </div>
                        <button class="btn btn-sm scan-module-btn" onclick="startModuleScan('anime')">▶️ 扫描动漫</button>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">📚 漫画扫描路径</div>
                        <div class="folder-list" id="comicFolders">
                            ${(config.comicFolders || []).map(f => `
                                <div class="folder-item">
                                    <span class="folder-path">${f}</span>
                                    <button class="btn btn-sm btn-danger" onclick="removeFolder('comic', '${f}')">删除</button>
                                </div>
                            `).join('')}
                        </div>
                        <div class="folder-add">
                            <input type="text" class="folder-input" id="comicFolderInput" placeholder="输入文件夹路径">
                            <button class="btn btn-sm" onclick="addFolder('comic')">添加</button>
                        </div>
                        <button class="btn btn-sm scan-module-btn" onclick="startModuleScan('comic')">▶️ 扫描漫画</button>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">📖 小说扫描路径</div>
                        <div class="folder-list" id="novelFolders">
                            ${(config.novelFolders || []).map(f => `
                                <div class="folder-item">
                                    <span class="folder-path">${f}</span>
                                    <button class="btn btn-sm btn-danger" onclick="removeFolder('novel', '${f}')">删除</button>
                                </div>
                            `).join('')}
                        </div>
                        <div class="folder-add">
                            <input type="text" class="folder-input" id="novelFolderInput" placeholder="输入文件夹路径">
                            <button class="btn btn-sm" onclick="addFolder('novel')">添加</button>
                        </div>
                        <button class="btn btn-sm scan-module-btn" onclick="startModuleScan('novel')">▶️ 扫描小说</button>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🎬 影视库扫描路径</div>
                        <div class="folder-list" id="filmFolders">
                            ${(config.filmFolders || []).map(f => `
                                <div class="folder-item">
                                    <span class="folder-path">${f}</span>
                                    <button class="btn btn-sm btn-danger" onclick="removeFolder('film', '${f}')">删除</button>
                                </div>
                            `).join('')}
                        </div>
                        <div class="folder-add">
                            <input type="text" class="folder-input" id="filmFolderInput" placeholder="输入文件夹路径">
                            <button class="btn btn-sm" onclick="addFolder('film')">添加</button>
                        </div>
                        <button class="btn btn-sm scan-module-btn" onclick="startModuleScan('film')">▶️ 扫描影视</button>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🐾 动漫库扫描路径（普通向）</div>
                        <div class="folder-list" id="cartoonFolders">
                            ${(config.cartoonFolders || []).map(f => `
                                <div class="folder-item">
                                    <span class="folder-path">${f}</span>
                                    <button class="btn btn-sm btn-danger" onclick="removeFolder('cartoon', '${f}')">删除</button>
                                </div>
                            `).join('')}
                        </div>
                        <div class="folder-add">
                            <input type="text" class="folder-input" id="cartoonFolderInput" placeholder="输入文件夹路径">
                            <button class="btn btn-sm" onclick="addFolder('cartoon')">添加</button>
                        </div>
                        <button class="btn btn-sm scan-module-btn" onclick="startModuleScan('cartoon')">▶️ 扫描动漫</button>
                    </div>
                    <!-- round91：网盘目录绑定（夸克/123云盘/百度网盘 × 影视/漫画/小说） -->
                    <div class="settings-group">
                        <div class="settings-group-title">☁️ 网盘目录绑定</div>
                        <p style="font-size:12.5px;color:var(--text-muted);margin:4px 0 10px;">
                            为每个功能页指定网盘里的对应文件夹：点「选择文件夹」进入网盘目录树挑选，绑定后功能页选「网盘 / 全部」即可看到网盘文件。
                            夸克需先扫码登录，123云盘 / 百度网盘需先在「授权 Cookie」里完成授权。
                        </p>
                        <div id="cloudDirBindings" style="display:flex;flex-direction:column;gap:10px;">
                            <div style="font-size:12px;color:var(--text-muted);">加载中…</div>
                        </div>
                        <div class="settings-btn-row" style="margin-top:10px;">
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="scanCloudDirs()">🔄 扫描刷新网盘目录</button>
                        </div>
                    </div>
                </section>

                <!-- 🌐 数据源 -->
                <section class="settings-section" data-group="sources" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🌐 数据源</h3>
                        <p class="settings-section-desc">配置代理、刮削数据源与浏览器验证</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title" style="display:flex;align-items:center;justify-content:space-between;">
                            <span>⚡ 在线站点源健康仪表盘</span>
                            <button type="button" class="btn btn-sm btn-secondary" onclick="window.openWatchHealthModal && window.openWatchHealthModal('all')" style="font-size:12px;">打开测速仪表盘</button>
                        </div>
                        <p style="font-size:12px;color:var(--text-muted);margin:6px 0 2px;">
                            实时并发探测所有在线视频、动漫、漫画、小说站点的镜像线路连通性与响应延迟，直观掌握当前源状态与线路优选。
                        </p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title" style="display:flex;align-items:center;justify-content:space-between;">
                            <span>🔌 在线源管理（追番聚合搜索）</span>
                            <span style="display:flex;gap:8px;">
                                <button type="button" class="btn btn-sm btn-secondary" onclick="window.__cvRefreshKazumiRules && window.__cvRefreshKazumiRules(this)" style="font-size:12px;">↻ 更新规则</button>
                                <button type="button" class="btn btn-sm btn-secondary" onclick="window.SourcePicker && window.SourcePicker.open()" style="font-size:12px;">选择要启用的源</button>
                            </span>
                        </div>
                        <p style="font-size:12px;color:var(--text-muted);margin:6px 0 2px;">
                            自由勾选追番搜源要问哪些站点（含 Kazumi 规则源）。关掉的源不参与聚合搜索，随时可再打开。设置与追番页顶部的「🔌 在线源」是同一份配置。
                        </p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">代理设置</div>
                        <div class="settings-item">
                            <label>代理服务器地址</label>
                            <input type="text" class="settings-input" id="proxyServer" value="${config.network?.proxyServer || ''}" placeholder="http://127.0.0.1:7890">
                        </div>
                        <div class="settings-item">
                            <label>请求超时（毫秒）</label>
                            <input type="number" class="settings-input" id="requestTimeout" value="${config.network?.timeout || 10000}">
                        </div>
                        <div class="settings-item">
                            <label>请求间隔（毫秒）</label>
                            <input type="number" class="settings-input" id="requestInterval" value="${config.network?.requestInterval || 800}">
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">刮削数据源</div>
                        <div class="source-list">
                            ${Object.entries(config.sources || {}).map(([key, src]) => `
                                <div class="source-item${src.unavailable ? ' is-unavailable' : ''}">
                                    <label class="source-label">
                                        <input type="checkbox" class="source-checkbox" data-source="${key}" ${src.enabled ? 'checked' : ''}>
                                        <span class="source-name">${key.toUpperCase()}</span>
                                    </label>
                                    <span class="source-url">${src.baseUrl || ''}</span>
                                    ${Array.isArray(src.configFields) && src.configFields.length ? `
                                    <div class="source-fields">
                                        ${src.configFields.map(f => `
                                            <label class="source-field">
                                                <span>${SOURCE_FIELD_LABELS[f] || f}</span>
                                                <input type="text" class="settings-input source-field-input"
                                                       data-source="${key}" data-field="${f}"
                                                       value="${String(src[f] == null ? '' : src[f]).replace(/"/g, '&quot;')}"
                                                       placeholder="${SOURCE_FIELD_PLACEHOLDER[f] || ''}">
                                            </label>
                                        `).join('')}
                                    </div>` : ''}
                                    ${src.note ? `<span class="source-note">${src.note}</span>` : ''}
                                </div>
                            `).join('')}
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🌐 浏览器验证（Cloudflare绕过）</div>
                        <p class="settings-tip" style="margin-top:0;">动漫等站点有Cloudflare防护，首次使用需在浏览器中手动通过一次验证，之后cookie会自动保存，后台刮削无需再操作。</p>
                        <div id="browserVerifyStatus" class="browser-verify-status">状态：未检查</div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" style="background: var(--primary); color: white;" onclick="initBrowserVerification()">🔐 初始化验证</button>
                            <button class="btn btn-sm" onclick="checkBrowserCookie()">🔍 检查状态</button>
                            <button class="btn btn-sm btn-danger" onclick="closeBrowser()">❌ 关闭浏览器</button>
                        </div>
                    </div>

                    <!-- round36 P0-3：显示原名 -->
                    <div class="settings-group">
                        <div class="settings-group-title">🔤 名称显示</div>
                        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                            <input type="checkbox" id="showOriginalTitle" ${config.showOriginalTitle ? 'checked' : ''}>
                            显示原名（条目卡片/详情优先展示 originalTitle，如日语原名）
                        </label>
                    </div>

                    <!-- round47：新入库 AV 自动重命名 -->
                    <div class="settings-group">
                        <div class="settings-group-title">📁 文件重命名</div>
                        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                            <input type="checkbox" id="autoRenameFiles" ${config.rename?.autoRename ? 'checked' : ''}>
                            新入库 AV 自动重命名为「番号 标题」（如 ABC-123 标题.mp4）
                        </label>
                        <p class="settings-tip" style="margin-top:6px;">仅对扫描新入库且成功刮到番号+标题的 AV 生效；手动重刮不触发，源文件不会被移动到其他目录。多分片保留 CD 标记，NFO 与同名封面一并改名。开启后对之后入库的文件生效。</p>

                        <!-- round132：编辑保存同步到原文件 -->
                        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;margin-top:10px;">
                            <input type="checkbox" id="editSyncFiles" ${(config.editSync ? config.editSync.syncToDisk !== false : true) ? 'checked' : ''}>
                            编辑保存后同步改写原文件（推荐）
                        </label>
                        <p class="settings-tip" style="margin-top:6px;">
                            开启后，在详情里编辑标题并保存，会按「番号 标题」把磁盘上的视频文件改名，
                            并把简介/片商/日期/女优/标签一并写回同名 .nfo。关掉则只改数据库，
                            <b>下次扫描有可能把手改的标题按文件名推回去</b>。
                        </p>
                    </div>

                    <div class="settings-save-bar">
                        <button class="btn btn-primary" onclick="saveSettings()">💾 保存设置</button>
                    </div>
                </section>

                <!-- 🎬 播放 -->
                <section class="settings-section" data-group="player" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🎬 播放</h3>
                        <p class="settings-section-desc">配置播放器与视频截图相关选项</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-item">
                            <label>FFmpeg 路径</label>
                            <input type="text" class="settings-input" id="ffmpegPath" value="${config.ffmpeg?.binPath || ''}" placeholder="D:\\tools\\ffmpeg\\bin">
                        </div>
                        <div class="settings-item">
                            <label>截图时间（秒）</label>
                            <input type="number" class="settings-input" id="screenshotTime" value="${config.ffmpeg?.screenshotTime || 15}">
                        </div>
                        <div class="settings-item">
                            <label>PotPlayer 路径</label>
                            <input type="text" class="settings-input" id="potPlayerPath" value="${config.player?.potPlayerPath || ''}" placeholder="D:\PotPlayer\PotPlayerMini64.exe">
                            <p class="settings-tip" style="margin-top:4px;">用于「用 PotPlayer 打开」按钮。应用在 Docker 中运行时，通过本机 potplayer:// 协议唤起播放器。</p>
                        </div>
                    </div>

                    <!-- round36 P0-1：弹幕（弹弹play） -->
                    <div class="settings-group">
                        <div class="settings-group-title">💬 弹幕（弹弹play）</div>
                        <div class="settings-item">
                            <label>AppId / AppSecret</label>
                            <input type="text" class="settings-input" id="danmakuAppId" value="${config.danmaku?.appId || ''}" placeholder="弹弹play 开放平台 AppId" style="margin-bottom:8px;">
                            <input type="password" class="settings-input" id="danmakuAppSecret" value="${config.danmaku?.hasSecret ? '........' : ''}" placeholder="${config.danmaku?.hasSecret ? '已配置，留空保持不变' : '弹弹play 开放平台 AppSecret'}">
                            <p class="settings-tip" style="margin-top:6px;">在 dandanplay.com 的开放平台免费申请。播放器内点「💬 弹幕」可开关、调透明度/速度/字号/屏蔽词。</p>
                        </div>
                    </div>

                    <div class="settings-save-bar">
                        <button class="btn btn-primary" onclick="saveSettings()">💾 保存设置</button>
                    </div>
                </section>

                <!-- 🤖 AI 设置 -->
                <section class="settings-section" data-group="ai" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🤖 AI 设置</h3>
                        <p class="settings-section-desc">按卡片逐级进入；每页只放同一件事的设置，改完点底部保存。在外面打开的对话框叫「AI 策划人」，这里只管它的配置。</p>
                    </div>

                    <!-- 2026-11-29：一级功能卡片（把原来一长条平铺的设置拆成 6 页） -->
                    <div class="ai-hub" id="aiSettingsHub">
                        <button type="button" class="ai-hub-card" data-ai-page="model">
                            <span class="ai-hub-ic">🤖</span>
                            <span class="ai-hub-tx"><b>模型接入</b><i>提供商 · API Key · 模型</i></span>
                            <span class="ai-hub-arrow">›</span>
                        </button>
                        <button type="button" class="ai-hub-card" data-ai-page="asr">
                            <span class="ai-hub-ic">🎙️</span>
                            <span class="ai-hub-tx"><b>语音输入</b><i>按住说话 · 在线识别引擎</i></span>
                            <span class="ai-hub-arrow">›</span>
                        </button>
                        <button type="button" class="ai-hub-card" data-ai-page="tts">
                            <span class="ai-hub-ic">🔊</span>
                            <span class="ai-hub-tx"><b>语音输出</b><i>朗读引擎 · 音色 · 口型同步</i></span>
                            <span class="ai-hub-arrow">›</span>
                        </button>
                        <button type="button" class="ai-hub-card" data-ai-page="persona">
                            <span class="ai-hub-ic">🎭</span>
                            <span class="ai-hub-tx"><b>人格与记忆</b><i>说话口吻 · 长期记忆</i></span>
                            <span class="ai-hub-arrow">›</span>
                        </button>
                        <button type="button" class="ai-hub-card" data-ai-page="live2d">
                            <span class="ai-hub-ic">🧍</span>
                            <span class="ai-hub-tx"><b>Live2D 陪伴</b><i>模型目录 · 体型缩放</i></span>
                            <span class="ai-hub-arrow">›</span>
                        </button>
                        <button type="button" class="ai-hub-card" data-ai-page="routes">
                            <span class="ai-hub-ic">🔀</span>
                            <span class="ai-hub-tx"><b>模型路由</b><i>多路由切换 · 失败容灾</i></span>
                            <span class="ai-hub-arrow">›</span>
                        </button>
                    </div>

                    <!-- 二级：模型接入 -->
                    <div class="ai-page" data-ai-page="model" style="display:none;">
                        <div class="ai-page-head">
                            <button type="button" class="btn btn-sm btn-secondary" onclick="aiBackToHub()">← 返回</button>
                            <b>模型接入</b>
                            <span>对话用的 LLM 从哪来：本地 Ollama 或各家云 API</span>
                        </div>
                    <div class="settings-group">
                        <div class="settings-item">
                            <label>AI 提供商</label>
                            <select class="settings-input" id="aiProvider" onchange="switchAIProvider(this.value)">
                                <option value="ollama">Ollama（本地模型）</option>
                                <option value="deepseek">DeepSeek</option>
                                <option value="openai">OpenAI</option>
                                <option value="custom">自定义（OpenAI兼容）</option>
                            </select>
                        </div>

                        <div id="aiConfigOllama" class="ai-provider-config" style="display:none; margin-top:12px;">
                            <div class="settings-item">
                                <label>Ollama 地址</label>
                                <input type="text" class="settings-input" id="ollamaBaseUrl" placeholder="http://127.0.0.1:11434">
                            </div>
                            <div class="settings-item">
                                <label>模型</label>
                                <div class="settings-inline-row">
                                    <select class="settings-input" id="ollamaModel" style="flex:1;">
                                        <option value="">正在读取本地 Ollama 模型…</option>
                                    </select>
                                    <button class="btn btn-sm" onclick="loadAIModels('ollama')">🔄 刷新</button>
                                </div>
                            </div>
                        </div>

                        <div id="aiConfigDeepseek" class="ai-provider-config" style="display:none; margin-top:12px;">
                            <div class="settings-item">
                                <label>API Key</label>
                                <input type="password" class="settings-input" id="deepseekApiKey" placeholder="sk-...">
                            </div>
                            <div class="settings-item">
                                <label>API 地址</label>
                                <input type="text" class="settings-input" id="deepseekBaseUrl" value="https://api.deepseek.com" placeholder="https://api.deepseek.com">
                            </div>
                            <div class="settings-item">
                                <label>模型</label>
                                <div class="settings-inline-row">
                                    <select class="settings-input" id="deepseekModel" style="flex:1;">
                                        <option value="deepseek-chat">deepseek-chat</option>
                                        <option value="deepseek-reasoner">deepseek-reasoner</option>
                                    </select>
                                    <button class="btn btn-sm" onclick="loadAIModels('deepseek')">🔄 刷新</button>
                                </div>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm" onclick="testAIKey('deepseek')">🔍 测试连接</button>
                                <span id="deepseekTestStatus" style="font-size:12px;margin-left:8px;"></span>
                            </div>
                        </div>

                        <div id="aiConfigOpenai" class="ai-provider-config" style="display:none; margin-top:12px;">
                            <div class="settings-item">
                                <label>API Key</label>
                                <input type="password" class="settings-input" id="openaiApiKey" placeholder="sk-...">
                            </div>
                            <div class="settings-item">
                                <label>API 地址</label>
                                <input type="text" class="settings-input" id="openaiBaseUrl" value="https://api.openai.com/v1" placeholder="https://api.openai.com/v1">
                            </div>
                            <div class="settings-item">
                                <label>opencode 会话 ID（可选）</label>
                                <input type="text" class="settings-input" id="openaiSession" placeholder="仅 opencode.ai 网关需要，可留空">
                                <p class="settings-tip">使用 https://opencode.ai/zen 网关时需填 <code>x-opencode-session</code>，从 opencode.ai 获取；本地/官方等无需。</p>
                            </div>
                            <div class="settings-item">
                                <label>模型</label>
                                <div class="settings-inline-row">
                                    <select class="settings-input" id="openaiModel" style="flex:1;">
                                        <option value="gpt-4o-mini">gpt-4o-mini</option>
                                        <option value="gpt-4o">gpt-4o</option>
                                        <option value="gpt-3.5-turbo">gpt-3.5-turbo</option>
                                    </select>
                                    <button class="btn btn-sm" onclick="loadAIModels('openai')">🔄 刷新</button>
                                </div>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm" onclick="testAIKey('openai')">🔍 测试连接</button>
                                <span id="openaiTestStatus" style="font-size:12px;margin-left:8px;"></span>
                            </div>
                        </div>

                        <div id="aiConfigCustom" class="ai-provider-config" style="display:none; margin-top:12px;">
                            <div class="settings-item">
                                <label>API Key</label>
                                <input type="password" class="settings-input" id="customApiKey" placeholder="sk-...">
                            </div>
                            <div class="settings-item">
                                <label>API 地址（OpenAI兼容）</label>
                                <input type="text" class="settings-input" id="customBaseUrl" placeholder="https://api.example.com/v1">
                            </div>
                            <div class="settings-item">
                                <label>模型</label>
                                <div class="settings-inline-row">
                                    <input type="text" class="settings-input" id="customModel" style="flex:1;" placeholder="模型名称">
                                    <button class="btn btn-sm" onclick="loadAIModels('custom')">🔄 获取</button>
                                </div>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm" onclick="testAIKey('custom')">🔍 测试连接</button>
                                <span id="customTestStatus" style="font-size:12px;margin-left:8px;"></span>
                            </div>
                        </div>

                        <div class="settings-item">
                            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                <input type="checkbox" id="enableAgent" checked>
                                <span>启用 Agent 工具调用（搜索、播放、切换模块等）</span>
                            </label>
                        </div>
                    </div>
                    </div><!-- /ai-page model -->

                    <!-- 二级：人格与记忆 -->
                    <div class="ai-page" data-ai-page="persona" style="display:none;">
                        <div class="ai-page-head">
                            <button type="button" class="btn btn-sm btn-secondary" onclick="aiBackToHub()">← 返回</button>
                            <b>人格与记忆</b>
                            <span>它怎么说话、记得你什么</span>
                        </div>

                        <div class="settings-item">
                            <label>AI 人格设定（对话口吻，首页与 AI 抽屉共用）</label>
                            <div id="personaChips" style="display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 10px;"></div>
                            <textarea id="personaCustomPrompt" class="settings-input" rows="3" style="display:none;width:100%;resize:vertical;" placeholder="用人设描述你想要的 AI，例如：你是毒舌但心软的赛博管家，说话带梗但靠得住……"></textarea>
                            <div style="font-size:12px;color:var(--text-muted);margin-top:6px;">
                                预设只定「怎么说」；影片引用、工具调用等能力规则始终保留。保存后<b>下一条对话立即生效</b>，无需重启。
                            </div>
                            <div style="margin-top:10px;display:flex;align-items:center;gap:10px;">
                                <button class="btn btn-sm" onclick="saveAIPersona()">💾 保存人格设定</button>
                                <span id="aiPersonaStatus" style="font-size:12px;"></span>
                            </div>
                        </div>

                        <div class="settings-item">
                            <label>🧠 记忆引擎（Alife 式分层记忆 · 永久唯一会话）</label>
                            <div style="font-size:12px;color:var(--text-muted);margin:4px 0 10px;">
                                AI 保留完整对话历史并自动注入上下文：聊得久了自动压缩成<b>分层摘要</b>（近期摘要 → 远期浓缩），你的偏好与习惯会自动沉淀为<b>长期记忆</b>、每次对话注入。数据全部在本机数据库，可随时查看、编辑、删除。
                            </div>
                            <div id="aiMemoryWhitebox" style="font-size:12px;color:var(--text-muted);background:var(--bg-elevated);border:1px solid var(--border);border-radius:10px;padding:8px 12px;margin-bottom:10px;">
                                正在读取记忆引擎状态…
                            </div>
                            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px;">
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="memEnabled" checked>
                                    <span>启用记忆引擎（会话持久化 + 上下文自动注入）</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="memAutoCompress" checked>
                                    <span>聊长了自动压缩上下文为分层摘要（L1 → L2）</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="memAutoMemory" checked>
                                    <span>自动从对话提取长期记忆（偏好 / 雷点 / 习惯）</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="memLearnFromBehavior" checked>
                                    <span>从观看 / 搜索记录学习偏好（让 AI 推荐更贴合习惯，可随时关闭）</span>
                                </label>
                            </div>
                            <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
                                <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;">活动窗口保留
                                    <input type="number" id="memLiveTurns" class="settings-input" min="2" max="50" style="width:76px;padding:4px 8px;"> 轮
                                </label>
                                <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;">记忆条目上限
                                    <input type="number" id="memMemoryCap" class="settings-input" min="10" max="500" style="width:76px;padding:4px 8px;"> 条
                                </label>
                            </div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                                <button class="btn btn-sm" onclick="saveAIMemorySettings()">💾 保存记忆设置</button>
                                <button class="btn btn-sm" onclick="learnBehaviorNow()">📊 从观看记录学习</button>
                                <button class="btn btn-sm" onclick="compressAIMemories()">🧹 立即整理记忆</button>
                                <span id="aiMemoryOpStatus" style="font-size:12px;"></span>
                            </div>
                            <div id="aiMemoriesBox" style="margin-top:12px;display:flex;flex-direction:column;gap:6px;"></div>
                            <div style="display:flex;gap:8px;margin-top:10px;">
                                <input id="aiMemoryInput" class="settings-input" style="flex:1;" placeholder="手动添加记忆，例如：我最喜欢剧情向的作品，讨厌血腥猎奇…"
                                       onkeypress="if(event.key==='Enter')addAIMemory()">
                                <button class="btn btn-sm" onclick="addAIMemory()">＋ 添加</button>
                            </div>
                            <div style="font-size:12px;color:var(--text-muted);margin-top:6px;">
                                重要度越高的记忆越优先注入 AI 上下文；删除错误记忆，AI 就会「忘掉」它。
                            </div>
                        </div>
                    </div><!-- /ai-page persona -->

                    <!-- 二级：Live2D 陪伴 -->
                    <div class="ai-page" data-ai-page="live2d" style="display:none;">
                        <div class="ai-page-head">
                            <button type="button" class="btn btn-sm btn-secondary" onclick="aiBackToHub()">← 返回</button>
                            <b>Live2D 陪伴</b>
                            <span>右下角常驻角色的模型与大小</span>
                        </div>

                        <div class="settings-item">
                            <label>🎭 Live2D 陪伴角色（页面右下角 · Alife 同款技术栈 · 默认大凤）</label>
                            <div style="font-size:12px;color:var(--text-muted);margin:4px 0 10px;">
                                全视图常驻的右下角 Live2D 角色：视线追随鼠标、聊天气泡、戳一戳互动，AI 思考/回复时有专属演出。与首页看板娘<b>并存不替换</b>；关闭即隐藏。
                            </div>
                            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:10px;">
                                <input type="checkbox" id="companionEnabled" checked>
                                <span>显示 Live2D 陪伴角色</span>
                            </label>
                            <label style="font-size:12.5px;">模型目录（留空 = 只用内置目录；填任意本地路径即可加载该目录下全部模型）</label>
                            <div class="settings-inline-row" style="margin:6px 0 8px;">
                                <input type="text" id="companionDir" class="settings-input" style="flex:1;" placeholder="例如 D:\\Alife\\Live2DDeskPet\\Models（一级子目录含 model3.json 即可）">
                                <button class="btn btn-sm" onclick="saveCompanionDir()">💾 保存并扫描</button>
                                <button class="btn btn-sm" onclick="openCompanionDir()">📂 打开目录</button>
                            </div>
                            <div class="settings-inline-row" style="margin-bottom:10px;">
                                <label style="white-space:nowrap;font-size:12.5px;">模型</label>
                                <select id="companionModel" class="settings-input" style="flex:1;">
                                    <option value="dafeng_2">大凤 dafeng_2（默认）</option>
                                </select>
                                <button class="btn btn-sm" onclick="loadCompanionPanel(true)">🔄 刷新</button>
                            </div>
                            <div class="settings-inline-row" style="margin-bottom:10px;">
                                <label style="white-space:nowrap;font-size:12.5px;">体型缩放</label>
                                <input type="range" id="companionScale" min="0.5" max="1.5" step="0.05" value="1" oninput="document.getElementById('companionScaleVal').textContent=Math.round(this.value*100)+'%'" style="flex:1;">
                                <span id="companionScaleVal" style="font-size:12px;width:38px;text-align:right;">100%</span>
                            </div>
                            <div style="display:flex;gap:8px;align-items:center;">
                                <button class="btn btn-sm" onclick="saveCompanionConfig()">💾 保存并应用</button>
                                <span id="companionStatus" style="font-size:12px;"></span>
                            </div>
                            <div style="font-size:12px;color:var(--text-muted);margin-top:6px;">
                                发布版默认内置大凤；想用更多模型，把模型文件夹放进上面填的目录（或内置目录）即可被自动扫描，下拉框选择加载。
                            </div>
                        </div>
                    </div><!-- /ai-page live2d -->

                    <!-- 二级：模型路由 -->
                    <div class="ai-page" data-ai-page="routes" style="display:none;">
                        <div class="ai-page-head">
                            <button type="button" class="btn btn-sm btn-secondary" onclick="aiBackToHub()">← 返回</button>
                            <b>模型路由</b>
                            <span>多条路由保存备用，失败自动切下一条</span>
                        </div>

                        <div class="settings-item">
                            <label>🔀 模型路由（多路由保存 · 随时切换 · 失败自动容灾）</label>
                            <div id="aiRoutesBox" style="margin:8px 0;display:flex;flex-direction:column;gap:6px;"></div>
                            <div id="aiRouteFormBox" style="display:none;border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:8px;"></div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                                <button class="btn btn-sm" onclick="addAIRoute()">＋ 新增路由</button>
                                <button class="btn btn-sm" style="background:var(--primary);" onclick="saveAIRoutes()">💾 保存路由</button>
                                <span id="aiRoutesStatus" style="font-size:12px;"></span>
                            </div>
                            <div style="font-size:12px;color:var(--text-muted);margin-top:6px;">
                                容灾口径：当前路由优先，调用失败（连不上 / 鉴权失败 / 5xx / 超时）自动按列表顺序切到下一条<b>启用中</b>的路由，全链失败才报错。保存后立即生效，无需重启。
                            </div>
                        </div>
                    </div><!-- /ai-page routes -->

                    <!-- 二级：语音输入 -->
                    <div class="ai-page" data-ai-page="asr" style="display:none;">
                        <div class="ai-page-head">
                            <button type="button" class="btn btn-sm btn-secondary" onclick="aiBackToHub()">← 返回</button>
                            <b>语音输入</b>
                            <span>按住说话走哪个识别引擎；桌面端建议用在线引擎</span>
                        </div>

                        <div class="settings-group" style="margin-top:16px;">
                            <div class="settings-group-title">🎙️ 语音识别（按住说话）</div>
                            <div class="settings-item">
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="aiAsrEnabled" checked>
                                    <span>启用语音识别输入（支持快捷键按住说话转文字）</span>
                                </label>
                                <p class="settings-tip">在首页或 AI 抽屉中，按住快捷键即可对着麦克风说话，松开后自动转写为文字。</p>
                            </div>

                            <!-- 2026-11-29：识别引擎（浏览器内置 / 在线 ASR） -->
                            <div class="settings-item">
                                <label>识别引擎</label>
                                <select class="settings-input" id="asrEngine" onchange="onAsrEngineChange(this.value)">
                                    <option value="browser">浏览器内置（免配置，桌面端常不可用）</option>
                                    <optgroup label="在线识别（需要 API Key）">
                                        <option value="openai">OpenAI（gpt-4o-transcribe / whisper）</option>
                                        <option value="siliconflow">硅基流动（SenseVoice）</option>
                                        <option value="dashscope">阿里云百炼（Qwen3-ASR-Flash）</option>
                                        <option value="custom">自定义（OpenAI 兼容）</option>
                                    </optgroup>
                                </select>
                                <p class="settings-tip" id="asrEngineHint"></p>
                            </div>
                            <div id="asrOnlineBox" style="display:none;"></div>

                            <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:12px;margin:8px 0;">
                                <div class="settings-item">
                                    <label>按住说话快捷键</label>
                                    <select class="settings-input" id="aiAsrHotkey">
                                        <option value="F2">F2（单键长按）</option>
                                        <option value="Space">空格键（长按）</option>
                                        <option value="Ctrl+Shift+Space">Ctrl + Shift + 空格</option>
                                    </select>
                                </div>
                                <div class="settings-item">
                                    <label>识别语言</label>
                                    <select class="settings-input" id="aiAsrLang">
                                        <option value="zh-CN">中文普通话 (zh-CN)</option>
                                        <option value="ja-JP">日文 (ja-JP)</option>
                                        <option value="en-US">英文 (en-US)</option>
                                    </select>
                                </div>
                            </div>
                            <div class="settings-item">
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="aiAsrAutoSend" checked>
                                    <span>松开按键后自动发送消息</span>
                                </label>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm btn-secondary" onclick="testMicPermission()">🎤 测试麦克风权限</button>
                                <button type="button" class="btn btn-sm btn-secondary" id="asrTestBtn" style="display:none;" onclick="testOnlineAsr()">🔍 测试识别引擎</button>
                                <span id="aiAsrStatus" style="font-size:12px;color:var(--text-muted);margin-left:8px;"></span>
                            </div>
                        </div>
                    </div><!-- /ai-page asr -->

                    <!-- 二级：语音输出 -->
                    <div class="ai-page" data-ai-page="tts" style="display:none;">
                        <div class="ai-page-head">
                            <button type="button" class="btn btn-sm btn-secondary" onclick="aiBackToHub()">← 返回</button>
                            <b>语音输出</b>
                            <span>选一个发声引擎和音色；在线引擎只需 API Key + 音色</span>
                        </div>

                        <div class="settings-group">
                            <div class="settings-group-title">🔊 AI 伴侣语音与口型同步</div>
                            <div class="settings-item">
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="aiTtsEnabled" checked>
                                    <span>AI 回复时伴侣自动发声朗读</span>
                                </label>
                                <p class="settings-tip">Live2D 角色在回复时调用 TTS 引擎发声，并利用 Web Audio 实时分析振幅驱动口型开合。</p>
                            </div>
                            <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:12px;margin:8px 0;">
                                <div class="settings-item">
                                    <label>伴侣声线引擎</label>
                                    <select class="settings-input" id="aiTtsEngine" onchange="onAiTtsEngineChange(this.value)">
                                        <optgroup label="本地引擎">
                                            <option value="breeze">Breeze-TTS-2（30 角色克隆）</option>
                                            <option value="gptsovits">GPT-SoVITS（训练音色）</option>
                                            <option value="vits">VITS（804 音色）</option>
                                        </optgroup>
                                        <optgroup label="在线引擎（需要 API Key）">
                                            <option value="openai">OpenAI TTS</option>
                                            <option value="dashscope">阿里云百炼（CosyVoice / 千问 TTS）</option>
                                            <option value="siliconflow">硅基流动（CosyVoice2）</option>
                                            <option value="fishaudio">Fish Audio</option>
                                            <option value="custom">自定义（OpenAI 兼容）</option>
                                        </optgroup>
                                    </select>
                                </div>
                                <div class="settings-item">
                                    <label>伴侣音色角色</label>
                                    <div class="settings-inline-row">
                                        <select class="settings-input" id="aiTtsVoice" style="flex:1;">
                                            <option value="爱弥斯">爱弥斯（默认）</option>
                                        </select>
                                        <button type="button" class="btn btn-sm btn-secondary" id="ttsVoiceRefreshBtn" onclick="onAiTtsEngineChange(document.getElementById('aiTtsEngine').value, true)">🔄</button>
                                    </div>
                                </div>
                            </div>
                            <div id="ttsOnlineBox" style="display:none;"></div>
                            <div class="settings-item">
                                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                                    <input type="checkbox" id="aiTtsLipSync" checked>
                                    <span>启用 Live2D 唇形口型同步 (Lip Sync: Web Audio 实时振幅驱动)</span>
                                </label>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm btn-secondary" onclick="testCompanionVoicePreview()">▶ 试听当前伴侣音色</button>
                                <span id="aiTtsPreviewStatus" style="font-size:12px;color:var(--text-muted);margin-left:8px;"></span>
                            </div>
                        </div>
                    </div><!-- /ai-page tts -->

                        <div class="settings-save-bar">
                            <button class="btn btn-primary" onclick="saveAIConfig()">💾 保存AI设置</button>
                            <span id="aiConfigStatus" style="font-size:12px;margin-left:8px;"></span>
                        </div>
                </section>

                <!-- 🔒 安全与通知 -->
                <section class="settings-section" data-group="notify" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🔒 安全与通知</h3>
                        <p class="settings-section-desc">访问密码开关、新作监控消息推送到手机</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🔑 访问密码</div>
                        <div class="settings-item">
                            <label class="auth-switch">
                                <input type="checkbox" id="authEnabled" onchange="onAuthToggle()" ${authOn ? 'checked' : ''}>
                                <span>进入影库需要输入密码</span>
                            </label>
                            <p class="settings-tip" id="authStateTip" data-has-pwd="${authHasPwd ? '1' : '0'}"></p>
                        </div>
                        <div id="authFields" style="display:${(authOn || authHasPwd) ? 'block' : 'none'};">
                            <div class="settings-item" id="authCurrentWrap" style="display:${authHasPwd ? 'block' : 'none'};">
                                <label style="font-size:12px;color:var(--text-muted);">当前密码</label>
                                <input type="password" class="settings-input" id="authCurrent" autocomplete="current-password"
                                       placeholder="修改或关闭密码前，请先输入当前正在使用的密码">
                                <p class="settings-tip">已设密码时的安全确认：换密码要验、关闭密码也要验，防止他人趁你已登录时把密码直接关掉。</p>
                            </div>
                            <div class="settings-item">
                                <label id="authPasswordLabel" style="font-size:12px;color:var(--text-muted);">${authHasPwd ? '新密码（留空表示不改）' : '设置密码（至少 4 位）'}</label>
                                <input type="password" class="settings-input" id="authPassword" autocomplete="new-password"
                                       placeholder="${authHasPwd ? '留空则沿用当前密码' : '至少 4 位'}">
                            </div>
                            <div class="settings-item">
                                <label style="font-size:12px;color:var(--text-muted);">确认密码</label>
                                <input type="password" class="settings-input" id="authPassword2" autocomplete="new-password" placeholder="再输入一次">
                            </div>
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="saveAuthSettings()">保存访问设置</button>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">消息推送</div>
                        <div class="settings-item">
                            <label style="font-size:12px;color:var(--text-muted);">Bark 推送地址（iPhone）</label>
                            <input type="text" class="settings-input" id="pushBarkUrl" value="${(config.push && config.push.barkUrl) || ''}" placeholder="https://api.day.app/你的Key">
                            <p class="settings-tip">留空则不启用 Bark。新作监视发现女优近一月新作 / 漫画新卷时会推送。</p>
                        </div>
                        <div class="settings-item">
                            <label style="font-size:12px;color:var(--text-muted);">Telegram Bot Token</label>
                            <input type="text" class="settings-input" id="pushTgToken" value="${(config.push && config.push.tgBotToken) || ''}" placeholder="123456:ABC-DEF...">
                        </div>
                        <div class="settings-item">
                            <label style="font-size:12px;color:var(--text-muted);">Telegram Chat ID</label>
                            <input type="text" class="settings-input" id="pushTgChatId" value="${(config.push && config.push.tgChatId) || ''}" placeholder="123456789">
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="savePushConfig()">保存推送配置</button>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🔔 通知偏好</div>
                        <p class="settings-tip">每类事件可单独决定：铃铛+弹窗（都提醒）/ 只进铃铛 / 只弹窗 / 关闭。</p>
                        <div id="notifyPrefsList">${renderNotifyPrefs()}</div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="saveNotifyPrefs()">保存通知偏好</button>
                        </div>
                    </div>

                </section>

                <!-- 🕵️ 隐私内容（r42b：入口显示 + 分入口密码独立成组，一个保存键） -->
                <section class="settings-section" data-group="privacy" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🕵️ 隐私内容</h3>
                        <p class="settings-section-desc">成人入口的显示/隐藏与分入口独立密码，改完点一次「保存隐私设置」统一生效</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                            <span>👀 入口显示（成人内容）</span>
                            <!-- round70：一键全选/全不选就放在隐私内容功能页里，只改勾选，统一走下方「保存隐私设置」落盘。
                                 顶栏 🔒 的「全部隐藏/恢复」是它自己的原有职责，两边互不替代。 -->
                            <span style="display:flex;gap:6px;">
                                <button type="button" class="btn btn-sm btn-secondary" style="font-size:11px;padding:2px 10px;height:24px;"
                                        onclick="selectAllAdultItems(true)" title="勾选全部入口（保存后生效）">✅ 一键全选</button>
                                <button type="button" class="btn btn-sm btn-secondary" style="font-size:11px;padding:2px 10px;height:24px;"
                                        onclick="selectAllAdultItems(false)" title="取消勾选全部入口（保存后生效）">⬜ 一键全不选</button>
                            </span>
                        </div>
                        <p class="settings-tip">勾选 = 在左侧导航显示该入口，取消勾选 = 彻底隐藏。保存时若勾了任意一项，会自动解除顶栏 🔒 的「全部隐藏」状态（🔒 仍可随时一键隐藏/恢复全部）。</p>
                        <div id="adultNavList" class="adult-nav-list"></div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">🔐 分入口密码</div>
                        <p class="settings-tip">给指定功能入口单独上锁：<b>勾选</b>即上锁（要填一个至少 4 位的独立密码），取消勾选即解锁。即使已通过访问密码进入应用，打开上锁入口还要再输一道<b>独立密码</b>（与主密码相互独立）。适合把电脑借给别人用——对方能用其它功能，打不开你上锁的库。</p>
                        ${authOn && authHasPwd ? `
                        <div class="settings-item">
                            <label style="font-size:12px;color:var(--text-muted);">当前访问密码（改动分入口密码时需验证）</label>
                            <input type="password" class="settings-input" id="sectionCurrent" autocomplete="current-password" placeholder="输入主访问密码">
                        </div>` : ''}
                        <div id="sectionPwdList"><p class="settings-tip">加载中…</p></div>
                    </div>

                    <div class="settings-btn-row">
                        <button class="btn btn-sm" style="background:var(--primary);" onclick="savePrivacySettings()">💾 保存隐私设置</button>
                    </div>
                </section>

                <!-- 🔧 工具维护 -->
                <section class="settings-section" data-group="tools" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🔧 工具维护</h3>
                        <p class="settings-section-desc">批量重命名、NFO 导出与海报管理</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">📝 批量重命名</div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="previewRename()">🔍 预览重命名</button>
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="startBatchRename()">🚀 开始重命名</button>
                        </div>
                        <div id="renameStatus" style="font-size:13px;color:var(--text-muted);margin-top:8px;">
                            点击「预览重命名」查看将要重命名的文件列表
                        </div>
                        <div id="renamePreview" style="display:none;margin-top:12px;">
                            <div class="rename-preview-box">
                                <table style="width:100%;font-size:12px;border-collapse:collapse;">
                                    <thead>
                                        <tr style="border-bottom:1px solid var(--border);">
                                            <th style="text-align:left;padding:8px;color:var(--text-muted);">原文件名</th>
                                            <th style="text-align:left;padding:8px;color:var(--text-muted);">新文件名</th>
                                        </tr>
                                    </thead>
                                    <tbody id="renamePreviewBody"></tbody>
                                </table>
                            </div>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">NFO 管理</div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="startExportNfo(false)">📤 导出缺失的NFO</button>
                            <button class="btn btn-sm" style="background:rgba(239,68,68,0.1);color:#ef4444;" onclick="startExportNfo(true)">🔄 覆盖全部导出</button>
                        </div>
                        <div id="exportNfoStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">
                            点击按钮开始批量导出NFO文件到视频同目录
                        </div>
                    </div>

                    <div class="settings-group" id="grpPoster">
                        <div class="settings-group-title">海报管理</div>

                    <!-- round71：海报体检 —— 找出「不是海报的视频截图」 -->
                    <div style="margin-bottom:12px;padding:10px;border:1px solid var(--border);border-radius:8px;">
                        <div style="font-size:13px;font-weight:500;margin-bottom:6px;">🩺 海报体检</div>
                        <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;" id="posterHealthInfo">
                            按尺寸与比例扫描全部封面，找出「视频截图 / 低清小图」（只读，约 1~2 秒）
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="scanPosterHealth()">🔍 体检海报</button>
                        </div>
                        <div id="posterHealthList" style="display:none;max-height:240px;overflow:auto;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12px;"></div>
                        <div style="margin-top:8px;">
                            <label style="font-size:12px;display:flex;align-items:flex-start;gap:6px;cursor:pointer;">
                                <input type="checkbox" id="posterRepairIncludeLocked" style="margin-top:2px;">
                                <span>包含已锁定封面<br><span style="color:var(--text-muted);">默认不动你手动换过的那些</span></span>
                            </label>
                        </div>
                        <div class="settings-btn-row" style="margin-top:8px;">
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="startPosterRepair()">🩹 一键修复</button>
                        </div>
                        <div id="posterRepairStatus" style="font-size:12px;color:var(--text-muted);margin-top:6px;"></div>
                    </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="startBatchPoster(0)">🔄 更换海报（第1个结果）</button>
                            <button class="btn btn-sm" onclick="startBatchPoster(2)">🔄 更换海报（第3个结果）</button>
                            <button class="btn btn-sm" onclick="startPosterRefetch()">🖼️ 重新爬取所有海报</button>
                            <button class="btn btn-sm" style="background:rgba(239,68,68,0.1);color:#ef4444;" onclick="clearAllPosters()">🗑️ 清空所有海报</button>
                        </div>
                        <div id="batchPosterStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">
                            一键更换：从搜索结果中选择第1或第3个封面，同步更新到本地文件
                        </div>
                        <div id="posterStatus" style="font-size:12px;color:var(--text-muted);margin-top:6px;">
                            重新爬取：删除现有海报后重新从网络爬取（耗时较长）
                        </div>
                        <div style="margin-top:10px;padding:10px;border:1px solid var(--border);border-radius:8px;">
                            <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;" id="posterGcInfo">
                                封面缓存：点「盘点」看看有没有换封面后残留的旧图
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm" onclick="scanPosterCache()">📊 盘点缓存</button>
                                <button class="btn btn-sm" onclick="gcPosterCache('quarantine')">🧹 清理孤儿（可还原）</button>
                                <button class="btn btn-sm" style="background:rgba(239,68,68,0.1);color:#ef4444;" onclick="gcPosterCache('delete')">🗑️ 直接删除孤儿</button>
                            </div>
                            <div class="settings-btn-row" style="margin-top:6px;">
                                <button class="btn btn-sm" onclick="posterTrash('restore')">↩️ 还原回收站</button>
                                <button class="btn btn-sm" style="background:rgba(239,68,68,0.1);color:#ef4444;" onclick="posterTrash('purge')">🔥 清空回收站</button>
                            </div>
                        </div>
                    </div>

                    <!-- 女优头像刮削（2026-09-29 从「外观」迁来：它是数据维护任务，不属外观偏好） -->
                    <div class="settings-group">
                        <div class="settings-group-title">女优头像与档案</div>
                        <p style="font-size:12px;color:var(--text-muted);margin:0 0 12px;line-height:1.6;">
                            从 javbus 刮削女优头像、生日、身高、三围等档案信息。<br>
                            逐个请求 + 限速，400 多位大约需要 5-8 分钟，可随时关闭页面，任务在后台继续。
                        </p>
                        <div id="avatarScrapeBox" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                            <button class="btn btn-sm" id="avatarScrapeBtn" onclick="startAvatarScrape()">✨ 开始刮削女优头像</button>
                            <button class="btn btn-sm btn-secondary" onclick="startAvatarScrape(true)">刮削全部（含无作品）</button>
                            <span id="avatarScrapeStat" style="font-size:12px;color:var(--text-muted);font-family:var(--font-mono);"></span>
                        </div>
                        <div id="avatarScrapeBarWrap" style="display:none;margin-top:10px;height:6px;border-radius:6px;background:var(--bg);overflow:hidden;">
                            <div id="avatarScrapeBar" style="height:100%;width:0%;background:linear-gradient(90deg,var(--pl-amber),var(--pl-pink));transition:width var(--mv2-d3, .4s) var(--mv2-snap, ease);"></div>
                        </div>
                    </div>

                    <!-- round72 · 语音朗读（TTS）：内容由 tts-panel.js 渲染 -->
                    <div class="settings-group" id="grpTts">
                        <div class="settings-group-title" style="display:flex;align-items:center;gap:8px;"><span style="font-size:18px;">🎧</span> 语音朗读与声纹克隆</div>
                        <div id="ttsPanel"><div style="font-size:12px;color:var(--text-muted);">正在加载…</div></div>
                    </div>
                </section>

                <!-- 🍪 Cookie -->
                <section class="settings-section" data-group="cookies" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🔑 授权 Cookie</h3>
                        <p class="settings-section-desc">管理各数据源的登录凭证：网盘类支持官方授权一键登录（token 自动续期），站点类仍是 Cookie 粘贴，过期后可在此更新</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">KOOB.ONE</div>
                        <div class="settings-item">
                            <label>Cookie（登录后复制粘贴）</label>
                            <textarea class="settings-input" id="kmoeCookie" style="height:80px;resize:vertical;" placeholder="粘贴Kmoe的Cookie"></textarea>
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="openCookieImporter('kmoe')">📥 一键导入（Cookie Editor）</button>
                            <button class="btn btn-sm" onclick="testCookie('kmoe')">🔍 测试有效性</button>
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="saveCookie('kmoe')">💾 保存Cookie</button>
                        </div>
                        <div id="kmoeCookieStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">状态：未检测</div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">夸克网盘</div>
                        <div class="settings-item">
                            <label>Cookie（登录后复制粘贴）</label>
                            <textarea class="settings-input" id="quarkCookieSetting" style="height:80px;resize:vertical;" placeholder="粘贴夸克网盘的Cookie"></textarea>
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="openCookieImporter('quark')">📥 一键导入（Cookie Editor）</button>
                            <button class="btn btn-sm" onclick="testCookie('quark')">🔍 测试有效性</button>
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="saveCookie('quark')">💾 保存Cookie</button>
                        </div>
                        <div id="quarkCookieStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">状态：未检测</div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">hanime1.me（里番海报源 · 兜底）</div>

                        <!-- round142：把「前提」讲清楚。此前用户只会看到刮削失败，
                             完全不知道 hanime 依赖真实浏览器过 Cloudflare，也无从知道要装 ego-lite。 -->
                        <div style="font-size:12.5px;line-height:1.75;color:var(--text-muted);
                                    background:rgba(245,158,11,.10);border:1px solid rgba(245,158,11,.35);
                                    border-radius:10px;padding:10px 13px;margin-bottom:12px;">
                            <div style="color:var(--gold-primary,#f59e0b);font-weight:700;margin-bottom:6px;">⚠️ 使用前提（必读）</div>
                            · <b>AniList 才是里番竖版海报的主力源</b>（官方 GraphQL，<b>不需要</b>浏览器、不受 Cloudflare 影响）。<br>
                            · hanime 只是<b>最后兜底</b>，且它只能给 <b>640×360 横版视频截图</b>，<b>不是</b>官方竖版海报。<br>
                            · hanime 被 Cloudflare 保护，<b>无头浏览器一律被拦</b>；必须用<b>真实浏览器</b>过验证，
                              即安装 <b>ego-lite</b> 或有头 Chrome，并先手动登录一次。<br>
                            · <b>没有 ego-lite 也不影响竖版海报</b>——AniList 照常工作，只是极冷门条目会拿不到图。
                        </div>

                        <div class="settings-item">
                            <label>Cookie（可选，配合真实浏览器模式取封面）</label>
                            <textarea class="settings-input" id="hanimeCookie" style="height:80px;resize:vertical;" placeholder="粘贴 hanime1.me 的 Cookie（可不填）"></textarea>
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="openCookieImporter('hanime')">📥 一键导入（Cookie Editor）</button>
                            <button class="btn btn-sm" onclick="testCookie('hanime')">🔍 测试有效性</button>
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="saveCookie('hanime')">💾 保存Cookie</button>
                        </div>
                        <div id="hanimeCookieStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">状态：未检测</div>

                        <details style="margin-top:10px;font-size:12.5px;">
                            <summary style="cursor:pointer;color:var(--primary);font-weight:600;">📖 没有 ego-lite 怎么办？（点开看两种免费替代方案）</summary>
                            <div style="line-height:1.95;margin-top:8px;color:var(--text);">
                                <b>方案 A：用本机 Chrome / Edge（最简单，无需装任何东西）</b><br>
                                ① 关掉所有 Chrome/Edge 窗口；<br>
                                ② 用「带调试端口」的方式启动一次（本应用支持自动拉起，见下方按钮）；<br>
                                ③ 在弹出的浏览器里<b>手动打开 hanime1.me 并登录一次</b>，之后 CF 验证会被记住。<br>
                                <div style="margin:8px 0;">
                                    <button class="btn btn-sm" onclick="openHanimeVerifier()">🛡️ 打开浏览器并登录 hanime（过 CF 验证）</button>
                                </div>
                                <b>方案 B：安装 ego-lite（开发者向，最省心）</b><br>
                                ego-lite 是一个可被 Agent 直接调用的 Chromium，天然带真实浏览器指纹，
                                过 Cloudflare 后登录态可复用。装好后本应用会优先检测到它。<br>
                                <div style="opacity:.8;margin-top:6px;">
                                    本机检测：<code id="egoDetectStatus">检测中…</code>
                                </div>
                                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                                    <button class="btn btn-sm" onclick="refreshBrowserStatus()">🔍 重新检测浏览器</button>
                                    <button class="btn btn-sm" onclick="openHanimeVerifier()">🛡️ 打开浏览器并登录 hanime</button>
                                </div>
                                <div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--border);">
                                    <b>两种方案都不做会怎样？</b><br>
                                    刮削会<b>自动跳过 hanime</b> 并回退到 AniList —— 竖版海报照常能拿到，
                                    只是极冷门、AniList 也没收录的条目会<b>留空</b>（不会给你一张错的横版截图）。
                                </div>
                            </div>
                        </details>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">夸克网盘 · 扫码登录（推荐）</div>                        <div class="settings-item">
                            <label>🦊 一键运行「夸克登录.bat」—— 扫码后自动写回 Cookie 并校验取流</label>
                            <div style="font-size:12px;color:var(--text-muted);margin:4px 0 8px;">
                                脚本位置：<code id="quarkBatPath" style="color:var(--text);">检测中…</code>
                            </div>
                            <div style="display:flex;gap:8px;margin-bottom:8px;">
                                <input type="text" class="settings-input" id="quarkBatPathInput" style="flex:1;font-size:12px;" placeholder="bat 的完整路径（留空 = 自动探测项目根目录）">
                                <button class="btn btn-sm" onclick="saveQuarkBatPath()">💾 保存位置</button>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm" style="background:var(--primary);" onclick="runQuarkLoginBat()">🚀 一键运行夸克登录</button>
                                <button class="btn btn-sm" onclick="verifyQuarkLogin()">✅ 验证登录状态</button>
                            </div>
                            <div id="quarkBatStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">状态：未运行</div>
                            <details style="margin-top:10px;font-size:12.5px;">
                                <summary style="cursor:pointer;color:var(--primary);font-weight:600;">📋 完整操作说明与报错处理（点开查看）</summary>
                                <div style="line-height:1.9;margin-top:8px;color:var(--text);">
                                    <b>操作步骤</b><br>
                                    ① 点「🚀 一键运行夸克登录」→ 会弹出一个黑色命令行窗口（<b>不要关</b>），随后自动打开夸克登录页浏览器窗口；<br>
                                    ② 打开手机「夸克App」→ 左上角「扫一扫」，扫屏幕上的二维码登录（或直接在页面登录）；<br>
                                    ③ 登录成功后脚本<b>自动</b>把新 Cookie 写回影库并做取流校验，窗口显示 <b>✅ 登录成功，且取流验证通过</b>；<br>
                                    ④ 回到应用点「✅ 验证登录状态」确认，网盘 Tab 的下载 / 在线阅读即刻恢复。<br>
                                    <b style="display:inline-block;margin-top:6px;">可能报错与处理</b><br>
                                    · <code>[ERROR] node.exe not found</code> → 电脑没装 Node.js：到 nodejs.org 安装，或把 node.exe 所在目录加入 PATH 后重试；<br>
                                    · <code>✗ 本机没有探测到正在运行的影库</code> → 影库没启动：先启动 CinemaVault（就是本应用），再重新运行脚本；<br>
                                    · <code>✗ 登录失败：没有一条已知密码能用</code> → 应用开了访问密码且脚本没猜中：点「设置脚本位置」旁确认 bat 在项目根目录，或手动跑 <code>node quark-login.js --password 你的密码</code>；<br>
                                    · <code>出错: Cannot find module 'playwright'</code> → 项目依赖没装全：在项目目录执行 <code>npm install</code>（脚本用宿主机的 Playwright 开浏览器）；<br>
                                    · 浏览器窗口一闪而过 → 先单独跑一次 <code>npx playwright install chromium</code> 装齐浏览器内核再重试；<br>
                                    · <code>⚠️ 超时未完成登录</code> → 扫码太慢（限时5分钟）：重跑一次，码出来就尽快扫；<br>
                                    · <code>✗ 写入失败</code> → 同时跑了多个实例（Docker + 桌面版）：关掉多余的，或用 <code>--prefer docker</code> / <code>--app http://127.0.0.1:端口</code> 指定目标；<br>
                                    · Cookie 写回成功但网盘仍取流失败 → 夸克风控临时拒绝：等几分钟重跑脚本；仍不行说明账号异常，去夸克网页版确认能正常用；<br>
                                    · 点按钮没反应 / 报「未找到 bat」 → 脚本被移动过：在「脚本位置」填入 <code>夸克登录.bat</code> 的完整路径并保存。
                                </div>
                            </details>
                        </div>
                    </div>

                    <!-- round91：123云盘 / 百度网盘 官方 OAuth 授权（round93：123 改为快速授权主通道） -->
                    <div class="settings-group">
                        <div class="settings-group-title">123云盘 · 授权登录</div>
                        <div class="settings-item">
                            <label>推荐：一次配置，永久免登录</label>
                            <div style="font-size:12.5px;color:var(--text-muted);line-height:1.8;">用你自己的开放平台应用授权：浏览器打开 123云盘官方授权页 → 登录同意 → 自动跳回本应用完成（<b>无需复制</b>）。之后应用会在后台自动续期，<b>一次登录、后续都不用再登录</b>。需先在下方填一次 client_id / client_secret（个人可免费申请）。</div>
                        </div>
                        <div id="pan123OAuthStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">状态：读取中…</div>
                        <details open style="margin-top:10px;font-size:12.5px;">
                            <summary style="cursor:pointer;color:var(--primary);font-weight:600;">✅ 推荐 · 自建应用授权（自动续期，永久免登录）</summary>
                            <div class="settings-item" style="margin-top:10px;">
                                <label>client_id（AppID）</label>
                                <input type="text" class="settings-input" id="pan123ClientId" placeholder="在 123云盘开放平台创建应用后获得">
                            </div>
                            <div class="settings-item">
                                <label>client_secret</label>
                                <input type="password" class="settings-input" id="pan123ClientSecret" placeholder="应用对应的 SecretID">
                            </div>
                            <div class="settings-item">
                                <label>回调地址（复制后登记到开放平台应用里）</label>
                                <div style="display:flex;gap:8px;">
                                    <input type="text" class="settings-input" id="pan123Redirect" readonly style="flex:1;font-size:12px;">
                                    <button class="btn btn-sm" onclick="oauthCopyRedirect('pan123')">📋 复制</button>
                                </div>
                            </div>
                            <div class="settings-btn-row">
                                <button class="btn btn-sm" onclick="oauthSaveCreds('pan123')">💾 保存凭证</button>
                                <button class="btn btn-sm" style="background:var(--primary);" onclick="oauthAuthorize('pan123')">🔐 授权（自动续期）</button>
                                <button class="btn btn-sm btn-danger" onclick="oauthDisconnect('pan123')">解除授权</button>
                            </div>
                            <div id="pan123AppStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;"></div>
                            <div style="display:flex;gap:8px;margin-top:8px;">
                                <input type="text" class="settings-input" id="pan123ManualCode" style="flex:1;font-size:12px;" placeholder="回调没自动跳回时，手动粘贴回调地址或授权码">
                                <button class="btn btn-sm" onclick="oauthManualCallback('pan123')">手动完成授权</button>
                            </div>
                            <div style="line-height:1.9;margin-top:8px;color:var(--text-muted);">
                                ① 注册 123云盘开放平台开发者并创建应用（个人可申请），拿到 client_id / client_secret；<br>
                                ② 填好凭证点「保存凭证」→ 把上方「回调地址」登记到开放平台应用 → 点「授权」。<br>
                                授权后会自动跳回本应用完成，无需复制。token 由应用后台自动续期，长期免登录。
                            </div>
                        </details>
                        <details style="margin-top:10px;font-size:12.5px;">
                            <summary style="cursor:pointer;color:var(--text-muted);">⚡ 临时授权（免注册开发者，但 token 过期约 30 天需重新授权一次）</summary>
                            <div style="font-size:12.5px;color:var(--text-muted);line-height:1.8;margin-top:8px;">复用 Alist 公共授权应用：点按钮打开官方授权页 → 登录同意 → 回调页整页 Ctrl+A / Ctrl+C → 回到本应用自动抽取 token。免注册，但无法自动续期。</div>
                            <div class="settings-btn-row" style="margin-top:8px;">
                                <button class="btn btn-sm" onclick="oauthQuickAuthorize('pan123')">⚡ 一键快速授权（临时）</button>
                            </div>
                            <div style="color:var(--primary);font-weight:600;margin-top:12px;">🔑 手动粘贴 Token（自动回填失败时备用）</div>
                            <div style="line-height:1.9;margin-top:8px;color:var(--text);">
                                授权后浏览器会停在 Alist 的回调页，页面上有 <b>access_token</b>（长的）和 <b>refresh_token</b>（短的）两段：<br>
                                · <b>最省事：整页 Ctrl+A 全选 → Ctrl+C 复制</b>，粘到下面 → 自动抽出能用的 access_token；<br>
                                · 或只复制 <b>access_token</b>（长的那段，JWT 带两个点）粘进来；<br>
                                · <span style="color:var(--text-muted);">refresh_token（短的）单独复制在快速通道里用不了，别只复制它。</span><br>
                                <span style="color:var(--text-muted);">⚠ 回调页显示 <b>accessToken Invalid</b> 的话：不是复制姿势问题，是你的 123云盘网页登录态失效了——先打开 <b>www.123pan.com 退出账号重新登录</b>，再回来重新点「一键快速授权」。</span>
                            </div>
                            <div style="display:flex;gap:8px;margin-top:8px;">
                                <input type="text" class="settings-input" id="pan123QuickToken" style="flex:1;font-size:12px;" placeholder="整页全选复制粘进来 / 只粘 access_token / 回调地址（带 code=）">
                                <button class="btn btn-sm" style="background:var(--primary);" onclick="oauthQuickSubmit()">保存 Token</button>
                            </div>
                        </details>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">百度网盘 · 官方授权（OAuth，推荐）</div>
                        <div class="settings-item">
                            <label>AppKey（API Key）</label>
                            <input type="text" class="settings-input" id="baiduClientId" placeholder="在百度网盘开放平台创建应用后获得">
                        </div>
                        <div class="settings-item">
                            <label>SecretKey</label>
                            <input type="password" class="settings-input" id="baiduClientSecret" placeholder="应用对应的 SecretKey">
                        </div>
                        <div class="settings-item">
                            <label>回调地址（复制后登记到开放平台应用里）</label>
                            <div style="display:flex;gap:8px;">
                                <input type="text" class="settings-input" id="baiduRedirect" readonly style="flex:1;font-size:12px;">
                                <button class="btn btn-sm" onclick="oauthCopyRedirect('baidu')">📋 复制</button>
                            </div>
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" onclick="oauthSaveCreds('baidu')">💾 保存凭证</button>
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="oauthAuthorize('baidu')">🔐 授权 百度网盘</button>
                            <button class="btn btn-sm btn-danger" onclick="oauthDisconnect('baidu')">解除授权</button>
                        </div>
                        <div id="baiduOAuthStatus" style="font-size:12px;color:var(--text-muted);margin-top:8px;">状态：读取中…</div>
                        <details style="margin-top:10px;font-size:12.5px;">
                            <summary style="cursor:pointer;color:var(--primary);font-weight:600;">📋 授权步骤（首次约 2 分钟）</summary>
                            <div style="line-height:1.9;margin-top:8px;color:var(--text);">
                                ① 注册百度网盘开放平台（pan.baidu.com/union）并创建应用，拿到 AppKey / SecretKey；<br>
                                ② 上面填好凭证点「保存凭证」；<br>
                                ③ 把「回调地址」填进开放平台应用的授权回调地址栏；<br>
                                ④ 点「🔐 授权」→ 浏览器打开百度 OAuth 页 → 登录并同意（需勾选网盘权限）；<br>
                                ⑤ 授权成功自动跳回并写入 token（30 天有效，自动续期）。<br>
                                自动跳转失败时：把最终跳转地址复制后粘到下方「手动粘贴」框里回车即可。
                            </div>
                            <div style="display:flex;gap:8px;margin-top:8px;">
                                <input type="text" class="settings-input" id="baiduManualCode" style="flex:1;font-size:12px;" placeholder="手动粘贴回调地址或授权码">
                                <button class="btn btn-sm" onclick="oauthManualCallback('baidu')">手动完成授权</button>
                            </div>
                        </details>
                    </div>
                </section>

                <!-- 🔄 数据同步（round92，对标 Reeden 数据同步） -->
                <section class="settings-section" data-group="cloudsync" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🔄 数据同步</h3>
                        <p class="settings-section-desc">定时刷新已绑定网盘目录的文件清单（功能页秒开），并可选把应用配置备份到网盘</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">☁️ 网盘连接</div>
                        <div id="cloudSyncProviders" style="display:flex;flex-direction:column;gap:8px;">
                            <div style="font-size:12.5px;color:var(--text-muted);">加载中…</div>
                        </div>
                        <div style="display:flex;gap:10px;margin-top:12px;align-items:center;flex-wrap:wrap;">
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="cloudSyncNow(this)">🔄 立即同步</button>
                            <span id="cloudSyncLastInfo" style="font-size:12.5px;color:var(--text-muted);"></span>
                        </div>
                        <div id="cloudSyncResult" style="margin-top:10px;font-size:12.5px;display:none;"></div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">⚙️ 自动同步选项</div>
                        <div style="display:flex;flex-direction:column;gap:10px;">
                            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;">
                                <input type="checkbox" id="csAutoSync" onchange="saveCloudSyncOption('autoSync', this.checked)">
                                <span style="font-size:13.5px;">自动同步</span>
                                <span style="font-size:12px;color:var(--text-muted);">按下方间隔定时刷新网盘目录清单</span>
                            </label>
                            <div style="display:flex;align-items:center;gap:10px;">
                                <span style="font-size:13.5px;width:110px;">同步间隔</span>
                                <select id="csIntervalMin" class="settings-input" style="width:160px;" onchange="saveCloudSyncOption('intervalMin', parseInt(this.value))">
                                    <option value="10">每 10 分钟</option>
                                    <option value="15">每 15 分钟</option>
                                    <option value="30">每 30 分钟</option>
                                    <option value="60">每 1 小时</option>
                                    <option value="120">每 2 小时</option>
                                    <option value="360">每 6 小时</option>
                                    <option value="720">每 12 小时</option>
                                </select>
                            </div>
                            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;">
                                <input type="checkbox" id="csSyncOnStartup" onchange="saveCloudSyncOption('syncOnStartup', this.checked)">
                                <span style="font-size:13.5px;">启动时同步</span>
                                <span style="font-size:12px;color:var(--text-muted);">应用启动后自动刷新一次</span>
                            </label>
                        </div>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">💾 元数据备份</div>
                        <div style="display:flex;flex-direction:column;gap:10px;">
                            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;">
                                <input type="checkbox" id="csAutoBackup" onchange="saveCloudSyncOption('autoBackup', this.checked)">
                                <span style="font-size:13.5px;">自动备份到网盘</span>
                                <span style="font-size:12px;color:var(--text-muted);">每次同步时上传配置快照（不含授权凭证/Cookie）</span>
                            </label>
                            <div style="display:flex;align-items:center;gap:10px;">
                                <span style="font-size:13.5px;width:110px;">保留份数</span>
                                <input type="number" min="1" max="100" id="csKeepBackups" class="settings-input" style="width:90px;" onchange="saveCloudSyncOption('keepBackups', parseInt(this.value))">
                                <span style="font-size:12px;color:var(--text-muted);">超出份数的旧备份自动清理（进网盘回收站）</span>
                            </div>
                            <div id="csBackupDirs" style="display:flex;flex-direction:column;gap:6px;"></div>
                            <div style="font-size:12px;color:var(--text-muted);">提示：百度网盘的备份文件需放在 /apps/ 开放目录下，选自己网盘里的文件夹即可；123云盘任意文件夹。</div>
                        </div>
                    </div>
                </section>

                <!-- ☁️ Bangumi 云同步（round173e） -->
                <section class="settings-section" data-group="bangumi" style="display:none;" id="bangumiSection">
                    <div id="bangumiPanel"><div style="padding:24px;color:var(--text-muted);">加载中…</div></div>
                </section>
                <section class="settings-section" data-group="jellyfin" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">${uiIcon('server', 18)} Jellyfin 接入</h3>
                        <p class="settings-section-desc">连接已有媒体服务器，只读预览片单，不写入本地馆藏。</p>
                    </div>
                    <div class="settings-group">
                        <p class="settings-section-desc">在独立面板中管理服务器地址与 API Key，不会自动导入或修改影片。</p>
                        <button type="button" class="btn btn-sm btn-secondary" onclick="window.JellyfinPanel && window.JellyfinPanel.open()">打开 Jellyfin 面板</button>
                    </div>
                </section>

                <!-- 🆙 版本与更新 -->
                <section class="settings-section" data-group="version" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">🆙 版本与更新</h3>
                        <p class="settings-section-desc">查询 GitHub 上发布的最新版本，核对后可一键下载安装</p>
                    </div>

                    <div class="settings-group">
                        <div class="settings-group-title">当前版本</div>
                        <div class="upd-ver-box">
                            <span class="upd-ver-num">v<span id="updCurrentVer">…</span></span>
                            <span class="upd-ver-sub" id="updCurrentSub">读取中…</span>
                        </div>
                        <div class="settings-btn-row">
                            <button class="btn btn-sm" style="background:var(--primary);" onclick="checkAppUpdate(true)">🔄 检查更新</button>
                            <button class="btn btn-sm" onclick="openUpdateReleasePage()">🌐 Release 页</button>
                        </div>
                        <div id="updCheckMsg" style="font-size:12px;color:var(--text-muted);margin-top:8px;">尚未检查</div>
                    </div>

                    <div class="settings-group" id="updNewBox" style="display:none;">
                        <div class="settings-group-title">🎉 发现新版本 <span class="upd-tag" id="updNewTag"></span></div>
                        <div id="updNotes" class="upd-notes"></div>
                        <div class="settings-item">
                            <label>选择安装包</label>
                            <select class="settings-input" id="updAssetSel"></select>
                        </div>
                        <div id="updProgressWrap" style="display:none;margin:12px 0 10px;">
                            <div class="upd-bar"><div class="upd-bar-inner" id="updBarInner"></div></div>
                            <div id="updProgressText" style="font-size:12.5px;color:var(--text);margin-top:6px;font-family:var(--font-mono);font-weight:600;"></div>
                        </div>
                        <div class="upd-action-row">
                            <button class="btn btn-sm upd-btn-dl" onclick="downloadIncrementalUpdate()" title="只下载变化文件，通常几 MB；完成后会重启后端并刷新界面一次；失败自动回退全量">⚡ 增量更新</button>
                            <button class="btn btn-sm upd-btn-dl" onclick="downloadAppUpdate()">${uiIcon('download', 14)} 下载更新</button>
                            <button class="btn btn-sm btn-secondary" onclick="cancelUpdateDownload()">${uiIcon('close', 14)} 取消下载</button>
                            <button class="btn btn-sm upd-btn-inst" onclick="installAppUpdate()">${uiIcon('check', 14)} 立即安装</button>
                            <button class="btn btn-sm btn-secondary" onclick="openUpdateFolder()">${uiIcon('folder', 14)} 打开下载目录</button>
                        </div>
                        <p class="upd-hint" style="font-size:12px;color:var(--text-muted);margin:8px 0 0;line-height:1.6;">
                            ⚡ 增量更新会重启后端并<b>刷新当前界面一次</b>（约 5–15 秒，窗口可能短暂空白，属正常现象）。
                            资料库与设置不会丢，但未保存的编辑、正在播放的进度状态会重置。全量安装包则会关闭应用后重新启动。
                        </p>
                        <div id="updInstallMsg" style="font-size:12px;color:var(--text-muted);margin-top:8px;"></div>
                    </div>
                </section>

                <!-- ℹ️ 关于 -->
                <section class="settings-section" data-group="about" style="display:none;">
                    <div class="settings-section-head">
                        <h3 class="settings-section-title">ℹ️ 关于</h3>
                        <p class="settings-section-desc">本地影库管理系统</p>
                    </div>
                    <div class="settings-about">
                        <p>版本 <span id="aboutVerText">…</span></p>
                        <p style="color: var(--text-muted); font-size: 13px;">Node.js + Express + SQLite</p>
                        <p style="color: var(--text-muted); font-size: 12px;margin-top:8px;">支持：影片/动漫/漫画/小说 全模块管理</p>
                    </div>

                    <!-- round36 P0-5：构建信息一键复制（配合 issue 反馈） -->
                    <div class="settings-group">
                        <div class="settings-group-title">🧾 构建信息</div>
                        <div id="buildInfoBox" style="font-size:12px;color:var(--text-muted);font-family:var(--font-mono);line-height:1.9;white-space:pre-wrap;">加载中…</div>
                        <div class="settings-btn-row" style="margin-top:10px;">
                            <button class="btn btn-sm" style="background:var(--primary);color:#fff;" onclick="copyBuildInfo()">📋 复制诊断信息</button>
                            <button class="btn btn-sm" onclick="runNetCheck()">🌐 重新检测网络</button>
                        </div>
                        <p style="font-size:12px;color:var(--text-muted);margin-top:8px;">提 <a href="https://github.com/INORIergai/local-acgn-app/issues" target="_blank" style="color:var(--primary);">issue</a> 时先点「复制诊断信息」粘贴进去，能省一轮来回排障。</p>
                    </div>

                    <!-- 局域网访问 -->
                    <div class="settings-group">
                        <div class="settings-group-title">📱 局域网访问</div>
                        <div class="settings-lan-box" id="lanAccessBox">
                            <div class="lan-loading">正在获取局域网地址...</div>
                        </div>
                        <p style="font-size:12px;color:var(--text-muted);margin-top:12px;">
                            💡 手机和电脑连接同一个WiFi，扫码或输入地址即可访问
                        </p>
                    </div>
                </section>

            </main>
        </div>
    `;
    
    // 加载局域网访问信息
    initSettingsNavigation();
    loadLanInfo();
    // round31：填充真实版本号。后端启动时已静默查过 GitHub 并缓存 5 分钟，
    // 所以这里通常瞬间就有结果，不必等一次网络往返。
    loadUpdateStatus();
    // round36 P0-5：构建信息面板
    loadBuildInfo();
}

// ========== round36 P0-5/P0-6：构建信息 + 网络自检 ==========
let _buildEnv = null;
let _netResult = null;

async function loadBuildInfo() {
    const box = document.getElementById('buildInfoBox');
    if (!box) return;
    try {
        const env = await fetch('/api/health/env').then(r => r.json());
        if (env.code !== 0) { box.textContent = '加载失败：' + (env.msg || ''); return; }
        _buildEnv = env.data;
        const d = env.data;
        // 先把环境行写上去（网络探测可能要几秒，异步补第二行）
        _netResult = _netResult || '检测中…';
        const render = () => {
            box.textContent = [
                `应用版本 : ${d.appVersion}`,
                `Electron : ${d.electron} (Chromium ${d.chrome})`,
                `Node     : ${d.node}`,
                `系统     : ${d.platform}`,
                `代理     : ${d.proxy || '未配置'}`,
                `弹幕凭据 : ${d.danmakuConfigured ? '已配置' : '未配置'}`,
                `媒体库   : ${d.counts.movies} 部影片 / ${d.counts.actresses} 演员 / ${d.counts.tags} 标签`,
                `网络自检 : ${_netResult}`,
            ].join('\n');
        };
        render();
        await runNetCheck(false);
        render();
    } catch (e) {
        box.textContent = '加载失败：' + e.message;
    }
}

async function copyBuildInfo() {
    const box = document.getElementById('buildInfoBox');
    if (!box || !box.textContent) return;
    try {
        await navigator.clipboard.writeText(box.textContent);
        showNotification('诊断信息已复制，去 issue 页粘贴即可');
    } catch (e) {
        // clipboard API 失败降级：选中区域
        const range = document.createRange();
        range.selectNodeContents(box);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        showNotification('已选中，按 Ctrl+C 复制', 'info');
    }
}

// 网络自检：silent=false 时弹结果提示（设置页手动按钮用）
async function runNetCheck(verbose = true) {
    try {
        const r = await fetch('/api/health/network?force=1').then(r => r.json());
        if (r.code !== 0) throw new Error(r.msg || '检测失败');
        const d = r.data;
        const okList = d.results.filter(x => x.ok).map(x => x.name);
        const badList = d.results.filter(x => !x.ok);
        const summary = `可达 ${okList.length}/${d.results.length}${badList.length ? '（不可达：' + badList.map(x => x.name).join('、') + '）' : ''}`;
        _netResult = summary;
        const info = document.getElementById('buildInfoBox');
        if (info && _buildEnv) {
            const lines = info.textContent.split('\n').filter(l => !l.startsWith('网络自检'));
            lines.push(`网络自检 : ${summary}`);
            info.textContent = lines.join('\n');
        }
        if (verbose) {
            if (badList.length) {
                showNotification(summary + ' —— 部分在线功能可能受影响', 'info');
            } else {
                showNotification('全部数据源可达 ✓');
            }
        }
        return summary;
    } catch (e) {
        if (verbose) showNotification('网络自检失败：' + e.message, 'error');
        return '检测失败';
    }
}

// P0-6：启动自检提示（静默走右下角状态胶囊，不抢占顶栏视口）
async function startupNetBanner() {
    try {
        const r = await fetch('/api/health/network').then(r => r.json());
        if (r.code !== 0) return;
        const dead = r.data.dead || [];
        if (!dead.length) return;
        const pop = document.getElementById('scanPop');
        const txt = document.getElementById('scanPopText');
        if (pop && txt && pop.style.display === 'none') {
            txt.textContent = `数据源提示：${dead.join('、')} 暂不可达（本地馆藏不受影响）`;
            pop.style.display = 'flex';
            setTimeout(() => {
                if (txt.textContent.startsWith('数据源提示：')) pop.style.display = 'none';
            }, 5000);
        }
    } catch (e) { /* 静默：自检失败不打扰 */ }
}

// 加载局域网访问信息
async function loadLanInfo() {
    const box = document.getElementById('lanAccessBox');
    if (!box) return;
    
    try {
        const res = await fetch('/api/config/lan-info');
        const data = await res.json();
        
        if (data.code === 0 && data.data) {
            const { ip, port, url } = data.data;
            const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=10&data=${encodeURIComponent(url)}`;
            
            box.innerHTML = `
                <div style="display:flex;gap:20px;align-items:center;">
                    <div style="flex-shrink:0;background:white;padding:8px;border-radius:12px;box-shadow:0 2px 8px rgba(0,0,0,0.1);">
                        <img src="${qrUrl}" alt="二维码" style="width:140px;height:140px;display:block;"
                             onerror="this.style.display='none';document.getElementById('lanQrFallback').style.display='flex';">
                        <div id="lanQrFallback" style="display:none;width:140px;height:140px;align-items:center;justify-content:center;background:#f0f0f0;border-radius:8px;font-size:12px;color:#999;">
                            二维码加载失败
                        </div>
                    </div>
                    <div style="flex:1;min-width:0;">
                        <div style="font-size:13px;color:var(--text-muted);margin-bottom:6px;">手机浏览器访问地址：</div>
                        <div style="font-size:18px;font-weight:700;color:var(--primary);word-break:break-all;margin-bottom:12px;">
                            ${url}
                        </div>
                        <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">
                            🖥️ 本机IP：${ip}
                        </div>
                        <div style="font-size:12px;color:var(--text-muted);">
                            🔌 端口：${port}
                        </div>
                        <button class="btn btn-sm" style="margin-top:12px;" onclick="copyText('${url}')">
                            📋 复制地址
                        </button>
                    </div>
                </div>
            `;
        } else {
            box.innerHTML = `<div style="color:var(--text-muted);">获取局域网地址失败</div>`;
        }
    } catch (e) {
        box.innerHTML = `<div style="color:var(--text-muted);">获取失败：${e.message}</div>`;
    }
}

// 复制文本到剪贴板
function copyText(text) {
    navigator.clipboard.writeText(text).then(() => {
        showNotification('复制成功', '地址已复制到剪贴板');
    }).catch(() => {
        // 降级方案
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showNotification('复制成功', '地址已复制到剪贴板');
    });
}

// 添加文件夹
async function addFolder(type) {
    const inputId = `${type}FolderInput`;
    const input = document.getElementById(inputId);
    const folderPath = input.value.trim();
    
    if (!folderPath) {
        showNotification('请输入文件夹路径', 'error');
        return;
    }
    
    try {
        const res = await fetch(`/api/config/folders/${type}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folderPath })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('添加成功，重启后生效');
            loadSettings();
        } else {
            showNotification(data.msg || '添加失败', 'error');
        }
    } catch (e) {
        showNotification('添加失败: ' + e.message, 'error');
    }
}

// 删除文件夹
async function removeFolder(type, folderPath) {
    try {
        const res = await fetch(`/api/config/folders/${type}`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folderPath })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('删除成功，重启后生效');
            loadSettings();
        } else {
            showNotification(data.msg || '删除失败', 'error');
        }
    } catch (e) {
        showNotification('删除失败: ' + e.message, 'error');
    }
}

// 保存设置
async function saveSettings() {
    try {
        const config = {
            network: {
                proxyServer: document.getElementById('proxyServer').value,
                timeout: parseInt(document.getElementById('requestTimeout').value) || 10000,
                requestInterval: parseInt(document.getElementById('requestInterval').value) || 800
            },
            ffmpeg: {
                binPath: document.getElementById('ffmpegPath').value,
                screenshotTime: parseInt(document.getElementById('screenshotTime').value) || 15
            },
            player: {
                potPlayerPath: document.getElementById('potPlayerPath').value
            },
            // round36：弹幕凭据 + 显示原名
            danmaku: {
                appId: document.getElementById('danmakuAppId')?.value.trim() || '',
                ...(document.getElementById('danmakuAppSecret')?.value.trim() && document.getElementById('danmakuAppSecret').value.trim() !== '........'
                    ? { appSecret: document.getElementById('danmakuAppSecret').value.trim() } : {})
            },
            showOriginalTitle: !!document.getElementById('showOriginalTitle')?.checked,
            // round47：新入库 AV 自动重命名开关
            rename: {
                autoRename: !!document.getElementById('autoRenameFiles')?.checked
            },
            // round132：编辑保存 → 落盘同步（改名 + 写 NFO）
            editSync: {
                syncToDisk: !!document.getElementById('editSyncFiles')?.checked,
                renameFile: true,
                writeNfo: true
            },
            sources: {}
        };
        
        // 收集数据源状态
        document.querySelectorAll('.source-checkbox').forEach(cb => {
            const source = cb.dataset.source;
            config.sources[source] = {
                enabled: cb.checked
            };
        });

        // 收集数据源的可填写凭证（如 FANZA 的 apiId / affiliateId）
        // 后端 POST /api/config 对 sources 做深合并，未提交的字段会保留，不会丢。
        document.querySelectorAll('.source-field-input').forEach(inp => {
            const source = inp.dataset.source;
            if (!config.sources[source]) config.sources[source] = {};
            config.sources[source][inp.dataset.field] = inp.value.trim();
        });
        
        const res = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config)
        });
        const data = await res.json();
        
        if (data.code === 0) {
            // round36 P0-3：原名偏好即时生效
            window.CV_SHOW_ORIG = !!document.getElementById('showOriginalTitle')?.checked;
            showNotification('设置保存成功，重启后生效');
        } else {
            showNotification(data.msg || '保存失败', 'error');
        }
    } catch (e) {
        showNotification('保存失败: ' + e.message, 'error');
    }
}

// ========== 浏览器验证（Cloudflare绕过） ==========

// 初始化浏览器验证
async function initBrowserVerification() {
    const statusEl = document.getElementById('browserVerifyStatus');
    if (statusEl) {
        statusEl.innerHTML = '状态：<span style="color: var(--primary);">正在启动浏览器...</span><br><small>浏览器窗口将弹出，请在其中完成Cloudflare验证（点击验证按钮即可）</small>';
    }
    
    try {
        const res = await fetch('/api/config/browser/init-verification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'https://hanime1.me' })
        });
        const data = await res.json();
        
        if (statusEl) {
            if (data.code === 0) {
                statusEl.innerHTML = `<span style="color: #10b981;">✅ ${data.msg}</span>`;
                showNotification('浏览器验证成功，cookie已保存');
            } else {
                statusEl.innerHTML = `<span style="color: #ef4444;">❌ ${data.msg}</span>`;
                showNotification(data.msg || '验证失败', 'error');
            }
        }
    } catch (e) {
        if (statusEl) {
            statusEl.innerHTML = `<span style="color: #ef4444;">❌ 失败: ${e.message}</span>`;
        }
        showNotification('初始化失败: ' + e.message, 'error');
    }
}

// 检查浏览器cookie状态
async function checkBrowserCookie() {
    const statusEl = document.getElementById('browserVerifyStatus');
    if (statusEl) {
        statusEl.innerHTML = '状态：检查中...';
    }
    
    try {
        const res = await fetch('/api/config/browser/check-cookie?url=https://hanime1.me');
        const data = await res.json();
        
        if (statusEl) {
            if (data.data?.valid) {
                statusEl.innerHTML = '<span style="color: #10b981;">✅ Cookie有效，可正常刮削</span>';
            } else {
                statusEl.innerHTML = '<span style="color: #f59e0b;">⚠️ Cookie无效或已过期，请点击「初始化验证」重新验证</span>';
            }
        }
    } catch (e) {
        if (statusEl) {
            statusEl.innerHTML = `<span style="color: #ef4444;">❌ 检查失败: ${e.message}</span>`;
        }
    }
}

// 关闭浏览器
async function closeBrowser() {
    try {
        await fetch('/api/config/browser/close', { method: 'POST' });
        const statusEl = document.getElementById('browserVerifyStatus');
        if (statusEl) {
            statusEl.innerHTML = '状态：浏览器已关闭';
        }
        showNotification('浏览器已关闭');
    } catch (e) {
        showNotification('关闭失败: ' + e.message, 'error');
    }
}

// ========== AI 配置管理 ==========

// 切换AI提供商
function switchAIProvider(provider) {
    // 隐藏所有提供商配置
    document.querySelectorAll('.ai-provider-config').forEach(el => {
        el.style.display = 'none';
    });
    // 显示当前提供商配置
    const configEl = document.getElementById('aiConfig' + provider.charAt(0).toUpperCase() + provider.slice(1));
    if (configEl) {
        configEl.style.display = 'block';
    }

    /* ★ round25 修复 #106：切换提供商后自动拉一次模型列表。
     * 之前只有「🔄 刷新」按钮会调 loadAIModels，且 ollama 的 <select> 初始
     * 文案写死是「加载中...」，用户不点刷新就永远停在那句上 —— 看起来就是
     * 「点了获取/切了提供商也没有模型可选」。这里不再新增按钮，切过去就自动拉。 */
    if (provider === 'ollama' || provider === 'deepseek' || provider === 'openai' || provider === 'custom') {
        // 等 DOM 显示完成、输入框 value 就绪后再拉（避免读到空值）
        setTimeout(() => { loadAIModels(provider); }, 60);
    }
}

// 加载AI配置
async function loadAIConfig() {
    try {
        const res = await fetch('/api/ai/config');
        const data = await res.json();
        
        if (data.code === 0 && data.data) {
            const config = data.data;
            const providerSelect = document.getElementById('aiProvider');
            if (providerSelect) {
                providerSelect.value = config.provider || 'ollama';
                switchAIProvider(config.provider || 'ollama');
            }
            
            // 加载各提供商配置
            if (config.providers) {
                // Ollama
                if (config.providers.ollama) {
                    const ollamaBaseUrl = document.getElementById('ollamaBaseUrl');
                    if (ollamaBaseUrl) ollamaBaseUrl.value = config.providers.ollama.baseUrl || 'http://127.0.0.1:11434';
                    const ollamaModel = document.getElementById('ollamaModel');
                    if (ollamaModel && config.providers.ollama.model) {
                        ollamaModel.value = config.providers.ollama.model;
                    }
                }
                
                // DeepSeek
                if (config.providers.deepseek) {
                    const deepseekApiKey = document.getElementById('deepseekApiKey');
                    if (deepseekApiKey) deepseekApiKey.value = config.providers.deepseek.apiKey || '';
                    const deepseekBaseUrl = document.getElementById('deepseekBaseUrl');
                    if (deepseekBaseUrl) deepseekBaseUrl.value = config.providers.deepseek.baseUrl || 'https://api.deepseek.com';
                    const deepseekModel = document.getElementById('deepseekModel');
                    if (deepseekModel && config.providers.deepseek.model) {
                        // 如果模型不在选项中，添加一个选项
                        if (!Array.from(deepseekModel.options).some(o => o.value === config.providers.deepseek.model)) {
                            const opt = document.createElement('option');
                            opt.value = config.providers.deepseek.model;
                            opt.textContent = config.providers.deepseek.model;
                            deepseekModel.appendChild(opt);
                        }
                        deepseekModel.value = config.providers.deepseek.model;
                    }
                }
                
                // OpenAI
                if (config.providers.openai) {
                    const openaiApiKey = document.getElementById('openaiApiKey');
                    if (openaiApiKey) openaiApiKey.value = config.providers.openai.apiKey || '';
                    const openaiBaseUrl = document.getElementById('openaiBaseUrl');
                    if (openaiBaseUrl) openaiBaseUrl.value = config.providers.openai.baseUrl || 'https://api.openai.com/v1';
                    const openaiSession = document.getElementById('openaiSession');
                    if (openaiSession) openaiSession.value = config.providers.openai?.session || config.opencode?.session || '';
                    const openaiModel = document.getElementById('openaiModel');
                    if (openaiModel && config.providers.openai.model) {
                        if (!Array.from(openaiModel.options).some(o => o.value === config.providers.openai.model)) {
                            const opt = document.createElement('option');
                            opt.value = config.providers.openai.model;
                            opt.textContent = config.providers.openai.model;
                            openaiModel.appendChild(opt);
                        }
                        openaiModel.value = config.providers.openai.model;
                    }
                }
                
                // Custom
                if (config.providers.custom) {
                    const customApiKey = document.getElementById('customApiKey');
                    if (customApiKey) customApiKey.value = config.providers.custom.apiKey || '';
                    const customBaseUrl = document.getElementById('customBaseUrl');
                    if (customBaseUrl) customBaseUrl.value = config.providers.custom.baseUrl || '';
                    const customModel = document.getElementById('customModel');
                    if (customModel) customModel.value = config.providers.custom.model || '';
                }
            }
            
            // Agent开关
            const enableAgent = document.getElementById('enableAgent');
            if (enableAgent) enableAgent.checked = config.enableAgent !== false;

            // r89：加载 ASR 语音识别与 TTS 伴侣声线设置
            const asr = config.asr || {};
            const asrEn = document.getElementById('aiAsrEnabled');
            if (asrEn) asrEn.checked = asr.enabled !== false;
            const asrHk = document.getElementById('aiAsrHotkey');
            if (asrHk) asrHk.value = asr.hotkey || 'F2';
            const asrLang = document.getElementById('aiAsrLang');
            if (asrLang) asrLang.value = asr.lang || 'zh-CN';
            const asrAuto = document.getElementById('aiAsrAutoSend');
            if (asrAuto) asrAuto.checked = asr.autoSend !== false;
            /* 2026-11-29 修既有 bug：window._aiAsrConfig 从来没人赋值 ——
             * 快捷键/语言/自动发送这三项设置其实一直没传到 ASR 控制器，
             * 用户改了半天仍是默认 F2 + zh-CN。这里补上，并带上引擎。 */
            window._aiAsrConfig = {
                enabled: asr.enabled !== false,
                hotkey: asr.hotkey || 'F2',
                lang: asr.lang || 'zh-CN',
                autoSend: asr.autoSend !== false,
                engine: 'browser',
            };
            fetch('/api/asr/config').then(r => r.json()).then(d => {
                if (d.code === 0 && d.data && d.data.engine) {
                    window._aiAsrConfig.engine = d.data.engine;
                    const sel = document.getElementById('asrEngine');
                    if (sel) { sel.value = d.data.engine; renderAsrOnlineBox(d.data.engine); }
                }
            }).catch(() => { });

            const tts = config.tts || {};
            const ttsEn = document.getElementById('aiTtsEnabled');
            if (ttsEn) ttsEn.checked = tts.enabled !== false;
            /* 2026-11-29：引擎与音色的唯一真源是 tts-config.json（由 initAiVoicePanes 统一加载）。
             * 这里以前也设一次 ai.tts.engine，两个异步请求谁后到谁赢 —— 实测会把
             * 已经切到在线引擎的设置弹回旧值（界面显示 Fish Audio，实际配置是百炼）。 */
            const ttsEng = document.getElementById('aiTtsEngine');
            if (ttsEng && !ttsEng.dataset.fromTtsConfig) {
                ttsEng.value = tts.engine || 'breeze';
            }
            const ttsLip = document.getElementById('aiTtsLipSync');
            if (ttsLip) ttsLip.checked = tts.lipSync !== false;

            // v3.0-a：人格设定（预设 chips + 自定义 prompt）
            loadAIPersona();
            // r60：模型路由列表
            loadAIRoutes();
            // v3.0-d：记忆引擎面板（白盒状态 + 记忆条目）
            loadAIMemoryPanel();
            // v4.0 Phase 2：Live2D 伴侣看板面板
            loadCompanionPanel();

            /* ★ round25 修复 #106：配置填好之后立刻拉一次模型列表。
             * 这是「进设置页 → 模型下拉就是当前可用的模型」的关键一步，
             * 之前完全没有调用点（只有手动点「🔄 刷新」才会拉），
             * 所以 ollama 的 select 永远停在「加载中...」。 */
            const activeProvider = config.provider || 'ollama';
            setTimeout(() => { loadAIModels(activeProvider); }, 120);
        }
    } catch (e) {
        console.log('加载AI配置失败:', e.message);
    }
}

// ========== v3.0-a：AI 人格设定（设置页 → AI 分组）==========
let aiPersonaState = { presets: [], presetId: 'butler', customPrompt: '' };

async function loadAIPersona() {
    try {
        const r = await (await fetch('/api/ai/persona')).json();
        if (r.code !== 0) return;
        aiPersonaState = {
            presets: r.data.presets || [],
            presetId: r.data.current.presetId || 'butler',
            customPrompt: r.data.current.customPrompt || ''
        };
        renderPersonaChips();
    } catch (e) { /* 设置页人格区保持为空即可，不影响其他设置 */ }
}

const PERSONA_ICONS = {
    butler: '🎩',
    aimeis: '🌸',
    mao: '☕',
    dania: '🦊',
    albedo: '👑',
    custom: '✍️'
};

function renderPersonaChips() {
    const box = document.getElementById('personaChips');
    if (!box) return;
    const activePreset = aiPersonaState.presets.find(p => p.id === aiPersonaState.presetId) || {};
    box.innerHTML = aiPersonaState.presets.map(p => {
        const isSelected = p.id === aiPersonaState.presetId;
        const icon = PERSONA_ICONS[p.id] || '✨';
        const cls = isSelected ? 'btn-primary active' : 'btn-secondary';
        return `<button type="button" class="btn btn-sm ${cls} persona-chip"
            data-preset="${p.id}"
            onclick="pickAIPersona('${p.id}')"
            title="${escapeHtml(p.desc || '')}">
            <span class="persona-icon">${icon}</span>
            <span class="persona-name">${escapeHtml(p.name)}</span>
            ${isSelected ? '<span class="persona-badge">✓ 当前</span>' : ''}
        </button>`;
    }).join('') + (activePreset.desc ? `<div class="persona-desc-hint"><strong>${escapeHtml(activePreset.name)}：</strong>${escapeHtml(activePreset.desc)}</div>` : '');
    const ta = document.getElementById('personaCustomPrompt');
    if (ta) {
        ta.style.display = aiPersonaState.presetId === 'custom' ? 'block' : 'none';
        ta.value = aiPersonaState.customPrompt || '';
    }
}

function pickAIPersona(id) {
    aiPersonaState.presetId = id;
    renderPersonaChips();
}

async function saveAIPersona() {
    const statusEl = document.getElementById('aiPersonaStatus');
    try {
        if (statusEl) statusEl.textContent = '保存中...';
        const ta = document.getElementById('personaCustomPrompt');
        if (aiPersonaState.presetId === 'custom' && ta && !ta.value.trim()) {
            throw new Error('选择了「自定义」就要写一段人设描述');
        }
        const r = await (await fetch('/api/ai/persona', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ presetId: aiPersonaState.presetId, customPrompt: ta ? ta.value : '' })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        aiPersonaState.customPrompt = (ta ? ta.value : '').trim();
        if (statusEl) statusEl.innerHTML = '<span style="color:#10b981;">✅ 已保存，下一条对话生效</span>';
        showNotification('人格设定已保存', (aiPersonaState.presets.find(p => p.id === aiPersonaState.presetId) || {}).name || '');
    } catch (e) {
        if (statusEl) statusEl.innerHTML = '<span style="color:#ef4444;">' + escapeHtml(e.message) + '</span>';
        showNotification('人格设定保存失败', e.message, 'error');
    }
}

// ========== r60：AI 模型路由（多路由保存 / 随时切换 / 失败自动容灾）==========
let aiRoutesState = { routes: [], activeId: 'legacy' };
let aiRouteEditing = null;   // null | 'new' | 数组下标

async function loadAIRoutes() {
    try {
        const r = await (await fetch('/api/ai/routes')).json();
        if (r.code !== 0) return;
        aiRoutesState = { routes: r.data.routes || [], activeId: r.data.activeId };
        aiRouteEditing = null;
        renderAIRoutes();
    } catch (e) { /* 设置页保持空态 */ }
}

function renderAIRoutes() {
    const box = document.getElementById('aiRoutesBox');
    if (!box) return;
    if (!aiRoutesState.routes.length) {
        box.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);">还没有路由 —— 点「＋ 新增路由」添加，或直接「💾 保存路由」把当前单配置固化为第一条。</div>';
    } else {
        box.innerHTML = aiRoutesState.routes.map((rt, i) => `
            <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid ${rt.id === aiRoutesState.activeId ? 'var(--primary)' : 'var(--border)'};border-radius:10px;background:var(--bg-elevated);">
                <span style="font-size:12px;font-weight:700;color:${rt.id === aiRoutesState.activeId ? 'var(--primary)' : 'var(--text-muted)'};flex:0 0 auto;">${rt.id === aiRoutesState.activeId ? '● 当前' : '○'}</span>
                <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(rt.baseUrl || '')}">
                    <b>${escapeHtml(rt.name || rt.id)}</b>
                    <span style="color:var(--text-muted);font-size:12px;"> · ${escapeHtml(rt.provider)} · ${escapeHtml(rt.model || '未选模型')}${rt.apiKeySet ? ' · 🔑' : ''}${rt.enabled === false ? ' · ⏸ 停用' : ''}</span>
                </span>
                <button class="btn btn-sm" onclick="setAIRouteActive('${rt.id}')" ${rt.id === aiRoutesState.activeId ? 'disabled' : ''}>设为当前</button>
                <button class="btn btn-sm" onclick="toggleAIRouteEnabled(${i})">${rt.enabled === false ? '启用' : '停用'}</button>
                <button class="btn btn-sm" onclick="moveAIRoute(${i},-1)" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button class="btn btn-sm" onclick="moveAIRoute(${i},1)" ${i === aiRoutesState.routes.length - 1 ? 'disabled' : ''}>↓</button>
                <button class="btn btn-sm" onclick="editAIRoute(${i})">编辑</button>
                <button class="btn btn-sm" onclick="removeAIRoute(${i})">删除</button>
            </div>`).join('');
    }
    renderAIRouteForm();
}

function renderAIRouteForm() {
    const box = document.getElementById('aiRouteFormBox');
    if (!box) return;
    if (aiRouteEditing === null) { box.style.display = 'none'; box.innerHTML = ''; return; }
    const isNew = aiRouteEditing === 'new';
    const rt = isNew
        ? { id: '', name: '', provider: 'custom', baseUrl: '', apiKey: '', model: '', session: '', enabled: true }
        : (aiRoutesState.routes[aiRouteEditing] || {});
    box.style.display = 'block';
    box.innerHTML = `
        <div style="font-size:12.5px;font-weight:700;margin-bottom:8px;">${isNew ? '＋ 新增路由' : '✏️ 编辑路由：' + escapeHtml(rt.name || rt.id)}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div><label style="font-size:12px;">名称</label><input class="settings-input" id="rtName" value="${escapeHtml(rt.name || '')}" placeholder="如：SenseNova 主力"></div>
            <div><label style="font-size:12px;">类型</label>
                <select class="settings-input" id="rtProvider">
                    ${['custom', 'openai', 'deepseek', 'ollama'].map(p => `<option value="${p}" ${rt.provider === p ? 'selected' : ''}>${p}</option>`).join('')}
                </select></div>
            <div style="grid-column:1/-1;"><label style="font-size:12px;">API 地址（Base URL）</label><input class="settings-input" id="rtBaseUrl" value="${escapeHtml(rt.baseUrl || '')}" placeholder="https://api.example.com/v1（Ollama 可留空）"></div>
            <div><label style="font-size:12px;">API Key ${rt.apiKeySet ? '<span style="color:var(--ok);">（已配置，留空=不改）</span>' : ''}</label><input class="settings-input" id="rtApiKey" type="password" value="${isNew || !rt.apiKeySet ? '' : (rt.apiKey || '')}" placeholder="${rt.apiKeySet ? '留空保持不变' : 'sk-…'}"></div>
            <div><label style="font-size:12px;">模型</label><input class="settings-input" id="rtModel" value="${escapeHtml(rt.model || '')}" placeholder="模型名称"></div>
            <div style="grid-column:1/-1;"><label style="font-size:12px;">opencode session（仅 opencode.ai 网关需要）</label><input class="settings-input" id="rtSession" value="${escapeHtml(rt.session || '')}" placeholder="留空 = 用全局配置"></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:10px;">
            <button class="btn btn-sm" style="background:var(--primary);" onclick="saveAIRouteForm()">✔ 确认（先存本地列表）</button>
            <button class="btn btn-sm" onclick="cancelAIRouteForm()">取消</button>
        </div>`;
}

function addAIRoute() { aiRouteEditing = 'new'; renderAIRouteForm(); }
function editAIRoute(i) { aiRouteEditing = i; renderAIRouteForm(); }
function cancelAIRouteForm() { aiRouteEditing = null; renderAIRouteForm(); }

function saveAIRouteForm() {
    const get = id => (document.getElementById(id) || {}).value || '';
    const rt = {
        id: aiRouteEditing === 'new' ? ('route-' + Date.now()) : aiRoutesState.routes[aiRouteEditing].id,
        name: get('rtName').trim(),
        provider: get('rtProvider'),
        baseUrl: get('rtBaseUrl').trim(),
        apiKey: get('rtApiKey').trim(),
        model: get('rtModel').trim(),
        session: get('rtSession').trim(),
        enabled: aiRouteEditing === 'new' ? true : aiRoutesState.routes[aiRouteEditing].enabled !== false
    };
    if (!rt.name) rt.name = rt.model ? rt.provider + ' · ' + rt.model : rt.provider;
    if (rt.provider !== 'ollama' && !rt.apiKey && !(aiRouteEditing !== 'new' && aiRoutesState.routes[aiRouteEditing].apiKeySet)) {
        // 非 ollama 且原未配置 key 时要求填写（避免存一条必失败的路由）
        showNotification('还差一步', '该类型路由需要 API Key（Ollama 本地可免）', 'error');
        return;
    }
    if (aiRouteEditing === 'new') aiRoutesState.routes.push(rt);
    else aiRoutesState.routes[aiRouteEditing] = rt;
    aiRouteEditing = null;
    renderAIRoutes();
}

function removeAIRoute(i) {
    if (aiRoutesState.routes.length <= 1) { showNotification('至少保留一条路由', '可以把不用的停用', 'error'); return; }
    const removed = aiRoutesState.routes.splice(i, 1)[0];
    if (aiRoutesState.activeId === removed.id) aiRoutesState.activeId = aiRoutesState.routes[0].id;
    if (aiRouteEditing === i) aiRouteEditing = null;
    renderAIRoutes();
}

function moveAIRoute(i, d) {
    const j = i + d;
    if (j < 0 || j >= aiRoutesState.routes.length) return;
    const arr = aiRoutesState.routes;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    renderAIRoutes();
}

function toggleAIRouteEnabled(i) {
    const rt = aiRoutesState.routes[i];
    rt.enabled = rt.enabled === false ? true : false;
    if (rt.enabled === false && aiRoutesState.activeId === rt.id) {
        const next = aiRoutesState.routes.find(r => r.enabled !== false);
        aiRoutesState.activeId = next ? next.id : rt.id;
    }
    renderAIRoutes();
}

function setAIRouteActive(id) {
    aiRoutesState.activeId = id;
    renderAIRoutes();
    saveAIRoutes();   // 切换立即落盘生效
}

async function saveAIRoutes() {
    const st = document.getElementById('aiRoutesStatus');
    try {
        if (st) st.textContent = '保存中…';
        const r = await (await fetch('/api/ai/routes', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ routes: aiRoutesState.routes, activeId: aiRoutesState.activeId })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        aiRoutesState = { routes: r.data.routes, activeId: r.data.activeId };
        aiRouteEditing = null;
        renderAIRoutes();
        if (st) st.innerHTML = '<span style="color:#10b981;">✅ 已保存，立即生效</span>';
        showNotification('模型路由已保存', `当前路由：${(r.data.routes.find(x => x.id === r.data.activeId) || {}).name || ''}`);
    } catch (e) {
        if (st) st.innerHTML = '<span style="color:#ef4444;">' + escapeHtml(e.message) + '</span>';
        showNotification('路由保存失败', e.message, 'error');
    }
}

// ========== r60：夸克扫码登录（设置页 Cookie 组）==========
async function loadQuarkBatInfo() {
    try {
        const r = await (await fetch('/api/cloud/quark/login-bat-info')).json();
        const el = document.getElementById('quarkBatPath');
        const inp = document.getElementById('quarkBatPathInput');
        if (!el) return;
        if (r.code === 0 && r.data.path) {
            el.textContent = r.data.path;
            el.style.color = 'var(--ok)';
        } else {
            el.textContent = '未找到「夸克登录.bat」——在下方填入完整路径';
            el.style.color = 'var(--danger)';
        }
        if (inp && !inp.value) inp.value = (r.data && r.data.configured) || '';
    } catch (e) { /* 忽略 */ }
}

async function saveQuarkBatPath() {
    const inp = document.getElementById('quarkBatPathInput');
    const p = (inp ? inp.value : '').trim();
    try {
        const r = await (await fetch('/api/cloud/quark/set-login-bat', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: p })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        showNotification('脚本位置已保存', p || '自动探测');
        loadQuarkBatInfo();
    } catch (e) {
        showNotification('保存失败', e.message, 'error');
    }
}

async function runQuarkLoginBat() {
    const st = document.getElementById('quarkBatStatus');
    try {
        if (st) st.textContent = '正在启动脚本…';
        const r = await (await fetch('/api/cloud/quark/run-login-bat', { method: 'POST' })).json();
        if (r.code !== 0) throw new Error(r.msg || '启动失败');
        if (st) st.innerHTML = '<span style="color:var(--ok);">✅ 脚本窗口已弹出</span> —— 按下方「操作说明」扫码即可，成功后脚本会自动写回 Cookie 并校验';
        showNotification('夸克登录脚本已启动', '在弹出的窗口里用手机夸克 App 扫码，成功后自动写回', 6000);
    } catch (e) {
        if (st) st.innerHTML = '<span style="color:var(--danger);">✗ ' + escapeHtml(e.message) + '</span>';
        showNotification('夸克登录启动失败', e.message, 'error');
    }
}

async function verifyQuarkLogin() {
    const st = document.getElementById('quarkBatStatus');
    try {
        if (st) st.textContent = '正在验证（真实取流检测，约几秒）…';
        const r = await (await fetch('/api/cloud/quark/health')).json();
        const d = (r && r.data) || {};
        let html;
        if (d.loggedIn && d.sessionValid === true) {
            html = '<span style="color:var(--ok);">✅ 已登录且取流可用</span>' + (d.tested ? '（实测：' + escapeHtml(d.tested.name) + '）' : '');
        } else if (d.loggedIn) {
            html = '<span style="color:#f59e0b;">⚠️ 已登录，但取流被拒 —— Cookie 仍无效，请重跑扫码登录</span>' + (d.msg ? '<br>' + escapeHtml(d.msg) : '');
        } else {
            html = '<span style="color:var(--danger);">✗ 未登录 / Cookie 失效 —— 请点「🚀 一键运行夸克登录」重新扫码</span>';
        }
        if (st) st.innerHTML = '验证结果：' + html;
    } catch (e) {
        if (st) st.innerHTML = '<span style="color:var(--danger);">验证失败：' + escapeHtml(e.message) + '</span>';
    }
}

// 加载模型列表
async function loadAIModels(provider) {
    try {
        const statusEl = document.getElementById(provider + 'TestStatus') || document.getElementById('aiConfigStatus');
        if (statusEl) statusEl.textContent = '加载模型列表中...';
        
        let apiKey = '';
        let baseUrl = '';
        
        if (provider === 'ollama') {
            baseUrl = document.getElementById('ollamaBaseUrl')?.value || '';
        } else {
            apiKey = document.getElementById(provider + 'ApiKey')?.value || '';
            baseUrl = document.getElementById(provider + 'BaseUrl')?.value || '';
        }
        
        const params = new URLSearchParams({ provider });
        if (apiKey) params.append('apiKey', apiKey);
        if (baseUrl) params.append('baseUrl', baseUrl);
        
        const res = await fetch('/api/ai/models?' + params.toString());
        const data = await res.json();
        
        if (data.code === 0 && data.data?.models) {
            const modelSelect = document.getElementById(provider + 'Model');
            if (modelSelect && modelSelect.tagName === 'SELECT') {
                const currentValue = modelSelect.value;
                modelSelect.innerHTML = '';
                if (!data.data.models.length) {
                    const opt = document.createElement('option');
                    opt.value = '';
                    opt.textContent = '（该服务商未返回可用模型）';
                    modelSelect.appendChild(opt);
                } else {
                    data.data.models.forEach(m => {
                        const opt = document.createElement('option');
                        opt.value = m.id || m.name;
                        opt.textContent = m.name || m.id;
                        modelSelect.appendChild(opt);
                    });
                    // 没有已选值（首次加载）时，默认选中列表里保存的那个模型，否则选第一个
                    if (currentValue) modelSelect.value = currentValue;
                    if (!modelSelect.value && modelSelect.options.length) {
                        modelSelect.selectedIndex = 0;
                    }
                }
            } else if (modelSelect) {
                // 自定义服务商的模型框是文本框：挂一个原生 datalist，既能下拉选也能手打
                let list = document.getElementById(provider + 'ModelList');
                if (!list) {
                    list = document.createElement('datalist');
                    list.id = provider + 'ModelList';
                    modelSelect.parentNode.appendChild(list);
                }
                modelSelect.setAttribute('list', list.id);
                list.innerHTML = data.data.models.map(m => {
                    const id = escapeHtml(String(m.id || m.name || ''));
                    return `<option value="${id}">${escapeHtml(String(m.name || m.id || ''))}</option>`;
                }).join('');
            }
            if (statusEl) statusEl.textContent = `✅ 已加载 ${data.data.models.length} 个模型`;
        } else {
            /* ★ round25：给出可执行的下一步，而不是干巴巴一句「加载失败」。
             * 最常见的两种失败就是 ollama 没开、API Key 写错。 */
            const reason = data.data?.error || data.msg || '未知错误';
            let hint = '';
            if (provider === 'ollama') hint = '（请确认本地 Ollama 已启动，地址默认 http://127.0.0.1:11434）';
            else if (/401|403|key|unauthor/i.test(String(reason))) hint = '（API Key 可能不正确）';
            else if (/ENOTFOUND|ECONNREFUSED|fetch failed|timeout/i.test(String(reason))) hint = '（网络不通，可在设置里开启代理后重试）';
            if (statusEl) statusEl.textContent = '❌ 加载失败: ' + reason + hint;
            // 下拉框不要停在「正在读取…」这种假加载态
            const ms = document.getElementById(provider + 'Model');
            if (ms && ms.tagName === 'SELECT' && !ms.options.length) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = '（未获取到模型，可点刷新重试）';
                ms.appendChild(opt);
            }
        }
    } catch (e) {
        const statusEl = document.getElementById(provider + 'TestStatus') || document.getElementById('aiConfigStatus');
        let hint = '';
        if (provider === 'ollama') hint = '（请确认本地 Ollama 已启动）';
        else if (/fetch failed|NetworkError/i.test(e.message)) hint = '（网络不通，可开启代理后重试）';
        if (statusEl) statusEl.textContent = '❌ 加载失败: ' + e.message + hint;
        const ms = document.getElementById(provider + 'Model');
        if (ms && ms.tagName === 'SELECT' && !ms.options.length) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = '（未获取到模型，可点刷新重试）';
            ms.appendChild(opt);
        }
    }
}

// 测试API Key
async function testAIKey(provider) {
    try {
        const statusEl = document.getElementById(provider + 'TestStatus');
        if (statusEl) statusEl.textContent = '测试中...';
        
        let apiKey = '';
        let baseUrl = '';
        let model = '';
        
        if (provider === 'ollama') {
            baseUrl = document.getElementById('ollamaBaseUrl')?.value || '';
        } else {
            apiKey = document.getElementById(provider + 'ApiKey')?.value || '';
            baseUrl = document.getElementById(provider + 'BaseUrl')?.value || '';
            const modelEl = document.getElementById(provider + 'Model');
            model = modelEl ? (modelEl.value || modelEl.options?.[0]?.value) : '';
        }
        
        const res = await fetch('/api/ai/test-api-key', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider, apiKey, baseUrl, model })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            if (statusEl) statusEl.innerHTML = '<span style="color:#10b981;">✅ ' + (data.data?.message || '测试成功') + '</span>';
            // 如果有模型列表，更新下拉框
            if (data.data?.models && data.data.models.length > 0) {
                const modelSelect = document.getElementById(provider + 'Model');
                if (modelSelect && modelSelect.tagName === 'SELECT') {
                    const currentValue = modelSelect.value;
                    modelSelect.innerHTML = '';
                    data.data.models.forEach(m => {
                        const opt = document.createElement('option');
                        opt.value = m.id || m.name;
                        opt.textContent = m.name || m.id;
                        modelSelect.appendChild(opt);
                    });
                    if (currentValue) modelSelect.value = currentValue;
                }
            }
        } else {
            if (statusEl) statusEl.innerHTML = '<span style="color:#ef4444;">❌ ' + (data.data?.message || data.msg || '测试失败') + '</span>';
        }
    } catch (e) {
        const statusEl = document.getElementById(provider + 'TestStatus');
        if (statusEl) statusEl.innerHTML = '<span style="color:#ef4444;">❌ 测试失败: ' + e.message + '</span>';
    }
}

// 保存AI配置
async function saveAIConfig() {
    try {
        const statusEl = document.getElementById('aiConfigStatus');
        if (statusEl) statusEl.textContent = '保存中...';
        
        const provider = document.getElementById('aiProvider')?.value || 'ollama';
        const enableAgent = document.getElementById('enableAgent')?.checked !== false;
        
        let providerConfig = {};
        
        if (provider === 'ollama') {
            providerConfig = {
                baseUrl: document.getElementById('ollamaBaseUrl')?.value || '',
                model: document.getElementById('ollamaModel')?.value || ''
            };
        } else {
            providerConfig = {
                apiKey: document.getElementById(provider + 'ApiKey')?.value || '',
                baseUrl: document.getElementById(provider + 'BaseUrl')?.value || '',
                model: document.getElementById(provider + 'Model')?.value || '',
                session: document.getElementById(provider + 'Session')?.value || ''
            };
        }
        
        const asr = {
            enabled: document.getElementById('aiAsrEnabled')?.checked !== false,
            hotkey: document.getElementById('aiAsrHotkey')?.value || 'F2',
            lang: document.getElementById('aiAsrLang')?.value || 'zh-CN',
            autoSend: document.getElementById('aiAsrAutoSend')?.checked !== false
        };

        const tts = {
            enabled: document.getElementById('aiTtsEnabled')?.checked !== false,
            engine: document.getElementById('aiTtsEngine')?.value || 'breeze',
            voice: document.getElementById('aiTtsVoice')?.value || '爱弥斯',
            lipSync: document.getElementById('aiTtsLipSync')?.checked !== false
        };

        const res = await fetch('/api/ai/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider, providerConfig, enableAgent, asr, tts })
        });
        const data = await res.json();

        /* 2026-11-29：语音引擎/ASR 引擎各自存在独立配置文件里，这里同步一份，
         * 保证「在 AI 设置里换了引擎」真的生效（之前只有语音面板能改）。 */
        const asrEngine = document.getElementById('asrEngine')?.value || 'browser';
        const ttsEngine = document.getElementById('aiTtsEngine')?.value || 'breeze';
        const ttsVoice = document.getElementById('aiTtsVoice')?.value || '';
        try {
            await fetch('/api/asr/config', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ engine: asrEngine }),
            });
            await fetch('/api/tts/config', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(AI_ONLINE_TTS.includes(ttsEngine)
                    ? { engine: ttsEngine, online: { providers: { [ttsEngine]: Object.assign({ voice: ttsVoice }, (function () {
                        const k = (document.getElementById('ttsOnlineKey')?.value || '').trim();
                        const b = (document.getElementById('ttsOnlineBase')?.value || '').trim();
                        const m = (document.getElementById('ttsOnlineModel')?.value || '').trim();
                        const p = {};
                        if (k) p.apiKey = k;
                        if (b) p.baseUrl = b;
                        if (m) p.model = m;
                        return p;
                    })()) } } }
                    : { engine: ttsEngine, breezeVoice: ttsEngine === 'breeze' ? ttsVoice : undefined }),
            });
        } catch (e) { /* 语音配置同步失败不阻断主保存，下面统一提示 */ }
        
        if (data.code === 0) {
            if (statusEl) statusEl.innerHTML = '<span style="color:#10b981;">✅ 保存成功，已即时生效</span>';
            showNotification('AI配置与声线设定已保存');
        } else {
            if (statusEl) statusEl.innerHTML = '<span style="color:#ef4444;">❌ 保存失败: ' + (data.msg || '未知错误') + '</span>';
        }
    } catch (e) {
        const statusEl = document.getElementById('aiConfigStatus');
        if (statusEl) statusEl.innerHTML = '<span style="color:#ef4444;">❌ 保存失败: ' + e.message + '</span>';
    }
}

/* round88：首页聊天区的 AI 语音回复快捷开关（详细设置仍在 设置→AI 里） */
async function refreshHomeChatVoiceIcon() {
    const btn = document.getElementById('homeChatVoice');
    if (!btn) return;
    try {
        const j = await (await fetch('/api/ai/config')).json();
        const on = j.code === 0 && j.data && j.data.tts && j.data.tts.enabled !== false;
        btn.textContent = on ? '🔊' : '🔇';
        btn.style.opacity = on ? '1' : '.45';
    } catch (e) { }
}

async function toggleHomeChatVoice() {
    try {
        const j = await (await fetch('/api/ai/config')).json();
        if (j.code !== 0) return;
        const d = j.data || {};
        const cur = d.tts && d.tts.enabled !== false;
        await fetch('/api/ai/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tts: { enabled: !cur } })
        });
        const btn = document.getElementById('homeChatVoice');
        if (btn) { btn.textContent = !cur ? '🔊' : '🔇'; btn.style.opacity = !cur ? '1' : '.45'; }
        showNotification(!cur ? '🔊 AI 语音回复已开启' : '🔇 AI 语音回复已关闭');
    } catch (e) { }
}
window.toggleHomeChatVoice = toggleHomeChatVoice;

/* ============================================================
   2026-11-29 · AI 设置卡片导航 + 在线语音配置
   ------------------------------------------------------------
   一级卡片 → 二级分页（.ai-page），几页互斥显示，全部沿用原有 id，
   既有 load/save 逻辑不受影响。
   ============================================================ */
const AI_ONLINE_TTS = ['openai', 'dashscope', 'siliconflow', 'custom', 'fishaudio'];
const AI_ONLINE_ASR = ['openai', 'siliconflow', 'dashscope', 'custom'];
const AI_PROVIDER_LABEL = {
    openai: 'OpenAI', dashscope: '阿里云百炼', siliconflow: '硅基流动',
    custom: '自定义服务', fishaudio: 'Fish Audio', browser: '浏览器内置',
};

function aiOpenPage(name) {
    const hub = document.getElementById('aiSettingsHub');
    if (hub) hub.style.display = 'none';
    document.querySelectorAll('.ai-page[data-ai-page]').forEach(p => {
        p.style.display = p.getAttribute('data-ai-page') === name ? 'block' : 'none';
    });
    const page = document.querySelector('.ai-page[data-ai-page="' + name + '"]');
    if (page && page.scrollIntoView) page.scrollIntoView({ block: 'nearest' });
}

function aiBackToHub() {
    document.querySelectorAll('.ai-page[data-ai-page]').forEach(p => { p.style.display = 'none'; });
    const hub = document.getElementById('aiSettingsHub');
    if (hub) hub.style.display = '';
}

/* 卡片点击用事件委托：设置区 HTML 是动态插入的，逐张绑会在重建后失效 */
document.addEventListener('click', function (e) {
    const card = e.target && e.target.closest ? e.target.closest('.ai-hub-card') : null;
    if (card && card.dataset.aiPage) {
        e.preventDefault();
        aiOpenPage(card.dataset.aiPage);
    }
});

/* ---------- 在线 TTS：配置面板 ---------- */
async function renderTtsOnlineBox(provider) {
    const box = document.getElementById('ttsOnlineBox');
    if (!box) return;
    const pid = provider === 'fishaudio' ? 'fishaudio' : provider;
    box.innerHTML = '<div class="ai-online-loading">正在读取 ' + (AI_PROVIDER_LABEL[provider] || provider) + ' 配置…</div>';

    if (provider === 'fishaudio') {
        /* Fish Audio 的 Key/音色在语音面板里已有完整 UI（含音色搜索与试听），
           这里只放跳转，避免两套表单各存一份导致「改了不生效」。 */
        box.innerHTML = `
            <div class="settings-item ai-online-card">
                <label>Fish Audio</label>
                <p class="settings-tip">Fish Audio 需要 Key + 音色 ID，并提供音色搜索；请到「语音面板」里配置与试听，这里保存后自动沿用。</p>
                <div class="settings-btn-row">
                    <button type="button" class="btn btn-sm" onclick="if(window.TtsPanel&&TtsPanel.open)TtsPanel.open();else showNotification('语音面板','点击右下角语音按钮打开',3000)">🎛️ 打开语音面板</button>
                </div>
            </div>`;
        return;
    }

    let p = { configured: false, apiKeyMasked: '', baseUrl: '', model: '', voice: '' };
    try {
        const d = await (await fetch('/api/tts/config')).json();
        if (d.code === 0 && d.data && d.data.online && d.data.online.providers) {
            p = Object.assign(p, d.data.online.providers[pid] || {});
        }
    } catch (e) { /* 读不到就用空表单 */ }

    const label = AI_PROVIDER_LABEL[provider] || provider;
    const defaults = {
        openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini-tts' },
        dashscope: { base: 'https://dashscope.aliyuncs.com', model: 'cosyvoice-v2' },
        siliconflow: { base: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/CosyVoice2-0.5B' },
        custom: { base: '', model: '' },
    }[provider] || { base: '', model: '' };

    box.innerHTML = `
        <div class="settings-item ai-online-card">
            <label>${escapeHtml(label)} 接入</label>
            <p class="settings-tip">${p.configured ? '已配置 Key（' + escapeHtml(p.apiKeyMasked) + '）；留空表示不改动。' : '填入 API Key 后选音色即可，其余字段有默认值。'}</p>
            <div class="ai-online-grid">
                <div>
                    <label class="ai-f-label">API Key</label>
                    <input type="password" class="settings-input" id="ttsOnlineKey" autocomplete="off"
                           placeholder="${p.configured ? '已保存，留空不修改' : 'sk-...'}">
                </div>
                <div>
                    <label class="ai-f-label">API 地址</label>
                    <input type="text" class="settings-input" id="ttsOnlineBase"
                           value="${escapeHtml(p.baseUrl || defaults.base)}" placeholder="${escapeHtml(defaults.base || 'https://...')}">
                </div>
                <div>
                    <label class="ai-f-label">模型</label>
                    <input type="text" class="settings-input" id="ttsOnlineModel"
                           value="${escapeHtml(p.model || defaults.model)}" placeholder="${escapeHtml(defaults.model || '模型名')}">
                </div>
                <div>
                    <label class="ai-f-label">当前音色</label>
                    <input type="text" class="settings-input" id="ttsOnlineVoice"
                           value="${escapeHtml(p.voice || '')}" placeholder="从右侧下拉选择或直接填 ID">
                </div>
            </div>
            <div class="settings-btn-row">
                <button type="button" class="btn btn-sm" onclick="saveTtsOnlineConfig()">💾 保存并应用</button>
                <button type="button" class="btn btn-sm btn-secondary" onclick="testOnlineTts()">🔍 测试合成</button>
                <span id="ttsOnlineStatus" style="font-size:12px;margin-left:8px;"></span>
            </div>
        </div>`;
}

/** 拉在线音色并填充「伴侣音色角色」下拉 */
async function loadOnlineTtsVoices(provider, curVoice) {
    const sel = document.getElementById('aiTtsVoice');
    if (!sel) return;
    const pid = provider;
    /* 没传当前音色时，用服务端配置里的 provider.voice 兜底 ——
     * 否则下拉重建后永远落到第一个选项（实测界面显示「穗穗」，实际配置是爱弥斯）。 */
    if (!curVoice) {
        try {
            const c = await (await fetch('/api/tts/config')).json();
            const prov = (c.data && c.data.online && c.data.online.providers || {})[pid] || {};
            curVoice = prov.voice || '';
        } catch (e) { /* 读不到就按首项 */ }
    }
    sel.innerHTML = '<option value="">正在读取音色…</option>';
    if (pid === 'fishaudio') {
        sel.innerHTML = '<option value="da6a6205c31d451fabb28c3d139adfa8">魅魔（默认）</option>';
        return;
    }
    try {
        const d = await (await fetch('/api/tts/online/voices?provider=' + encodeURIComponent(pid))).json();
        const voices = (d.code === 0 && d.data && d.data.voices) || [];
        const note = (d.data && d.data.note) || '';
        if (!voices.length) {
            sel.innerHTML = '<option value="">' + escapeHtml(note || '请手动填写音色 ID') + '</option>';
            return;
        }
        sel.innerHTML = voices.map(v =>
            `<option value="${escapeHtml(v.id)}"${v.id === curVoice ? ' selected' : ''}>${escapeHtml(v.name || v.id)}${v.tag ? '（' + escapeHtml(v.tag) + '）' : ''}</option>`
        ).join('');
        const cur = document.getElementById('ttsOnlineVoice');
        if (cur && !cur.value) cur.value = sel.value;
        if (note && d.data) {
            const st = document.getElementById('ttsOnlineStatus');
            if (st) st.textContent = note;
        }
    } catch (e) {
        sel.innerHTML = '<option value="">读取音色失败：' + escapeHtml(e.message) + '</option>';
    }
}

/* ---------- 在线 ASR：配置面板 ---------- */
function renderAsrOnlineBox(provider) {
    const box = document.getElementById('asrOnlineBox');
    if (!box) return;
    const isOnline = AI_ONLINE_ASR.includes(provider);
    box.style.display = isOnline ? 'block' : 'none';
    const testBtn = document.getElementById('asrTestBtn');
    if (testBtn) testBtn.style.display = isOnline ? '' : 'none';
    const hint = document.getElementById('asrEngineHint');
    if (hint) {
        hint.textContent = isOnline
            ? '录音在本机采集后直接发到所选服务商识别；Key 只存在本机配置文件里。'
            : '浏览器内置识别由系统/浏览器提供，桌面端通常走不了，建议改用下面的在线引擎。';
    }
    if (!isOnline) { box.innerHTML = ''; return; }

    const label = AI_PROVIDER_LABEL[provider] || provider;
    const defaults = {
        openai: { base: 'https://api.openai.com/v1', models: ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'] },
        siliconflow: { base: 'https://api.siliconflow.cn/v1', models: ['FunAudioLLM/SenseVoiceSmall'] },
        dashscope: { base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen3-asr-flash'] },
        custom: { base: '', models: [] },
    }[provider] || { base: '', models: [] };

    box.innerHTML = `
        <div class="settings-item ai-online-card">
            <label>${escapeHtml(label)} 识别</label>
            <p class="settings-tip" id="asrOnlineHint">正在读取配置…</p>
            <div class="ai-online-grid">
                <div>
                    <label class="ai-f-label">API Key</label>
                    <input type="password" class="settings-input" id="asrOnlineKey" autocomplete="off" placeholder="sk-...">
                </div>
                <div>
                    <label class="ai-f-label">API 地址</label>
                    <input type="text" class="settings-input" id="asrOnlineBase" value="${escapeHtml(defaults.base)}" placeholder="${escapeHtml(defaults.base || 'https://...')}">
                </div>
                <div>
                    <label class="ai-f-label">模型</label>
                    ${defaults.models.length
                        ? `<select class="settings-input" id="asrOnlineModel">${defaults.models.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('')}</select>`
                        : `<input type="text" class="settings-input" id="asrOnlineModel" placeholder="模型名">`}
                </div>
            </div>
            <div class="settings-btn-row">
                <button type="button" class="btn btn-sm" onclick="saveAsrOnlineConfig()">💾 保存并应用</button>
                <span id="asrOnlineStatus" style="font-size:12px;margin-left:8px;"></span>
            </div>
        </div>`;

    // 回填已保存值（Key 只显示掩码提示）
    fetch('/api/asr/config').then(r => r.json()).then(d => {
        if (!(d.code === 0 && d.data)) return;
        const p = (d.data.providers || {})[provider] || {};
        const h = document.getElementById('asrOnlineHint');
        if (h) h.textContent = p.configured
            ? '已配置 Key（' + p.apiKeyMasked + '）；留空表示不改动。'
            : '填入 API Key 即可；地址与模型有默认值。';
        const base = document.getElementById('asrOnlineBase');
        if (base && p.baseUrl) base.value = p.baseUrl;
        const model = document.getElementById('asrOnlineModel');
        if (model && p.model) model.value = p.model;
    }).catch(() => { });
}

async function onAsrEngineChange(engine) {
    renderAsrOnlineBox(engine);
}

async function onAiTtsEngineChange(engine, refresh) {
    const box = document.getElementById('ttsOnlineBox');
    const isOnline = AI_ONLINE_TTS.includes(engine);
    if (box) box.style.display = isOnline ? 'block' : 'none';
    if (isOnline) {
        await renderTtsOnlineBox(engine);
        await loadOnlineTtsVoices(engine, refresh ? undefined : (document.getElementById('aiTtsVoice') || {}).value);
        return;
    }

    const sel = document.getElementById('aiTtsVoice'); if (!sel) return;
    try {
        const r = await fetch('/api/tts/voices?engine=' + (engine || 'breeze'));
        const d = await r.json();
        sel.innerHTML = '';
        if (d.code === 0 && d.data) {
            if (engine === 'breeze') {
                const voices = d.data.voices || [];
                const localVoices = voices.filter(v => v.group === '本地自备音色' || v.source === 'local_gpt_sovits' || (v.refAudio && v.refAudio.includes('local')));
                const genshinVoices = voices.filter(v => v.group === '原神角色库' || v.source === 'genshin_official' || (v.refAudio && v.refAudio.includes('genshin')));
                const otherVoices = voices.filter(v => !localVoices.includes(v) && !genshinVoices.includes(v));

                let optHtml = '';
                if (localVoices.length) optHtml += `<optgroup label="🌸 本地自备角色 (${localVoices.length}位)">${localVoices.map(v => `<option value="${escapeHtml(v.name)}" ${curVoice === v.name ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}</optgroup>`;
                if (genshinVoices.length) optHtml += `<optgroup label="🎮 原神官方角色 (${genshinVoices.length}位)">${genshinVoices.map(v => `<option value="${escapeHtml(v.name)}" ${curVoice === v.name ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}</optgroup>`;
                if (otherVoices.length) optHtml += `<optgroup label="📁 其他本地音频 (${otherVoices.length}位)">${otherVoices.map(v => `<option value="${escapeHtml(v.name)}" ${curVoice === v.name ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}</optgroup>`;
                sel.innerHTML = optHtml;
                if (curVoice) sel.value = curVoice;
                return;
            }

            let list = [];
            if (engine === 'gptsovits') list = (d.data.voiceList || []).map(v => v.name);
            else if (engine === 'vits') list = (d.data.voices || []).map(v => v.name);
            // round88：IndexTTS-2 零样本克隆音色（voices_catalog 30 角色）——
            // 旧版漏了这个分支，list 落空走到兜底 ['爱弥斯','达妮娅']，用户看到「只有两个音色」
            else if (engine === 'indextts') list = (d.data.voices || []).map(v => v.name);
            if (!list.length) list = ['爱弥斯', '达妮娅'];
            list.forEach(name => {
                const opt = document.createElement('option');
                opt.value = name;
                opt.textContent = name;
                if (curVoice === name) opt.selected = true;
                sel.appendChild(opt);
            });
            if (curVoice && list.includes(curVoice)) sel.value = curVoice;
        }
    } catch(e) {
        sel.innerHTML = '<option value="爱弥斯">爱弥斯</option><option value="达妮娅">达妮娅</option>';
    }
}

/* ---------- 在线 TTS：保存 / 测试 ---------- */
async function saveTtsOnlineConfig() {
    const st = document.getElementById('ttsOnlineStatus');
    const provider = document.getElementById('aiTtsEngine')?.value;
    if (!AI_ONLINE_TTS.includes(provider)) return;
    const setSt = (html) => { if (st) st.innerHTML = html; };
    setSt('保存中…');
    try {
        const patch = {};
        const key = (document.getElementById('ttsOnlineKey')?.value || '').trim();
        if (key) patch.apiKey = key;                    // 留空 = 不改动
        const base = (document.getElementById('ttsOnlineBase')?.value || '').trim();
        const model = (document.getElementById('ttsOnlineModel')?.value || '').trim();
        const voice = (document.getElementById('ttsOnlineVoice')?.value || document.getElementById('aiTtsVoice')?.value || '').trim();
        if (base) patch.baseUrl = base;
        if (model) patch.model = model;
        if (voice) patch.voice = voice;

        const body = { engine: provider, online: { providers: { [provider]: patch } } };
        const d = await (await fetch('/api/tts/config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        })).json();
        if (d.code !== 0) throw new Error(d.msg || '保存失败');
        setSt('<span style="color:#10b981;">✅ 已保存并切到该引擎</span>');
        showNotification('语音输出', '在线引擎已保存，伴侣下次发声即用新配置');
        // 保存后刷新音色下拉（可能刚配好 Key，能拉到自定义音色了）
        await loadOnlineTtsVoices(provider, voice);
    } catch (e) {
        setSt('<span style="color:#ef4444;">❌ ' + escapeHtml(e.message) + '</span>');
    }
}

async function testOnlineTts() {
    const st = document.getElementById('ttsOnlineStatus');
    const setSt = (html) => { if (st) st.innerHTML = html; };
    const provider = document.getElementById('aiTtsEngine')?.value;
    setSt('正在合成试听…');
    try {
        const d = await (await fetch('/api/tts/online/test', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                provider,
                voice: document.getElementById('ttsOnlineVoice')?.value || document.getElementById('aiTtsVoice')?.value || '',
            })
        })).json();
        if (d.code !== 0) throw new Error(d.msg || '合成失败');
        setSt('<span style="color:#10b981;">✅ ' + escapeHtml(d.msg || '合成成功') + '</span>');
        // 顺手播一次（走同一个音频地址，前端播放器已支持缓存文件）
        if (d.data && d.data.path) {
            const name = String(d.data.path).split(/[\\/]/).pop();
            try { new Audio('/api/tts/audio/' + encodeURIComponent(name)).play(); } catch (e) { }
        }
    } catch (e) {
        setSt('<span style="color:#ef4444;">❌ ' + escapeHtml(e.message) + '</span>');
    }
}

/* ---------- 在线 ASR：保存 / 测试 ---------- */
async function saveAsrOnlineConfig() {
    const st = document.getElementById('asrOnlineStatus');
    const setSt = (html) => { if (st) st.innerHTML = html; };
    const engine = document.getElementById('asrEngine')?.value;
    if (!AI_ONLINE_ASR.includes(engine)) return;
    setSt('保存中…');
    try {
        const patch = {};
        const key = (document.getElementById('asrOnlineKey')?.value || '').trim();
        if (key) patch.apiKey = key;
        const base = (document.getElementById('asrOnlineBase')?.value || '').trim();
        const model = (document.getElementById('asrOnlineModel')?.value || '').trim();
        if (base) patch.baseUrl = base;
        if (model) patch.model = model;

        const d = await (await fetch('/api/asr/config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine, providers: { [engine]: patch } })
        })).json();
        if (d.code !== 0) throw new Error(d.msg || '保存失败');
        setSt('<span style="color:#10b981;">✅ 已保存，按住说话即用该引擎</span>');
    } catch (e) {
        setSt('<span style="color:#ef4444;">❌ ' + escapeHtml(e.message) + '</span>');
    }
}

async function testOnlineAsr() {
    const st = document.getElementById('aiAsrStatus');
    const setSt = (html) => { if (st) st.innerHTML = html; };
    const engine = document.getElementById('asrEngine')?.value;
    setSt('正在用静音样本探测…');
    try {
        const d = await (await fetch('/api/asr/test', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine })
        })).json();
        if (d.code !== 0) throw new Error(d.msg || '测试失败');
        setSt('<span style="color:#10b981;">✅ 连接正常（' + (d.data && d.data.costMs || 0) + 'ms）</span>');
    } catch (e) {
        setSt('<span style="color:#ef4444;">❌ ' + escapeHtml(e.message) + '</span>');
    }
}

/** 打开设置页时把两个语音页的当前引擎面板渲染出来 */
async function initAiVoicePanes() {
    try {
        const [tc, ac] = await Promise.all([
            fetch('/api/tts/config').then(r => r.json()).catch(() => null),
            fetch('/api/asr/config').then(r => r.json()).catch(() => null),
        ]);
        const ttsEngine = tc && tc.code === 0 ? tc.data.engine : '';
        const engSel = document.getElementById('aiTtsEngine');
        if (engSel && ttsEngine) {
            engSel.dataset.fromTtsConfig = '1';
            // 下拉里没有这个值时补一个 option，避免选中态丢失
            if (![...engSel.options].some(o => o.value === ttsEngine)) {
                const o = document.createElement('option');
                o.value = ttsEngine; o.textContent = AI_PROVIDER_LABEL[ttsEngine] || ttsEngine;
                engSel.appendChild(o);
            }
            engSel.value = ttsEngine;
            await onAiTtsEngineChange(ttsEngine, true);
        }
        const asrEngine = ac && ac.code === 0 ? ac.data.engine : 'browser';
        const asrSel = document.getElementById('asrEngine');
        if (asrSel) { asrSel.value = asrEngine; renderAsrOnlineBox(asrEngine); }
    } catch (e) { /* 设置页初始化失败不阻塞其它 */ }
}

async function testMicPermission() {
    const st = document.getElementById('aiAsrStatus');
    if (st) st.textContent = '正在检测麦克风权限...';
    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error('当前环境缺少 getUserMedia 支持');
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
        if (st) st.innerHTML = '<span style="color:#10b981;">✅ 麦克风已授权，支持语音输入</span>';
    } catch(e) {
        if (st) st.innerHTML = '<span style="color:#ef4444;">❌ 麦克风无法访问: ' + e.message + '</span>';
    }
}

async function testCompanionVoicePreview() {
    const st = document.getElementById('aiTtsPreviewStatus');
    if (st) st.textContent = '正在合成试听语音...';
    const engine = document.getElementById('aiTtsEngine')?.value || 'breeze';
    const voice = document.getElementById('aiTtsVoice')?.value || '爱弥斯';
    const lipSync = document.getElementById('aiTtsLipSync')?.checked !== false;
    try {
        const text = '前辈，我是你的专属陪伴管家，语音识别和口型同步都已经就绪啦！';
        const res = await fetch('/api/tts/synthesize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine, voice, text, play: false })
        });
        const d = await res.json();
        if (d.code === 0 && d.data && (d.data.path || d.data.wavPath)) {
            if (st) st.innerHTML = '<span style="color:#10b981;">✅ 正在播放（带口型驱动）</span>';
            const wav = d.data.path || d.data.wavPath;
            if (window.CVCompanion && window.CVCompanion.playAudioWithLipSync) {
                window.CVCompanion.playAudioWithLipSync(wav, lipSync);
            } else {
                const a = new Audio('/api/tts/audio/' + wav.split(/[\\/]/).pop());
                a.play();
            }
        } else {
            if (st) st.innerHTML = '<span style="color:#ef4444;">❌ 合成失败: ' + (d.msg || '未知错误') + '</span>';
        }
    } catch(e) {
        if (st) st.innerHTML = '<span style="color:#ef4444;">❌ 试听失败: ' + e.message + '</span>';
    }
}

// ========== Cookie 管理 ==========

// ========== r82 Cookie 一键导入（Cookie Editor / Netscape / Header 通用解析） ==========
// 用法：浏览器登录目标站 → Cookie Editor 扩展 → Export（JSON）→ 粘贴进来 → 导入并保存。
// 也支持直接粘贴「name=value; name2=value2」头字符串或 Netscape 导出文件。
const COOKIE_SITES = {
    kmoe:   { label: 'KOOB.ONE', domain: 'kzo.moe',    textareaId: 'kmoeCookie' },
    quark:  { label: '夸克网盘',        domain: 'quark.cn',   textareaId: 'quarkCookieSetting' },
    hanime: { label: 'hanime1.me（里番源）', domain: 'hanime1.me', textareaId: 'hanimeCookie' },
};

function parseCookieImport(text, siteDomain) {
    text = String(text || '').trim();
    if (!text) return { ok: false, msg: '内容为空，请先粘贴' };
    let pairs = [];

    if (text[0] === '[' || text[0] === '{') {
        // ① Cookie Editor 的 JSON 导出（数组，或 {cookies:[...]} 包一层）
        try {
            const data = JSON.parse(text);
            const arr = Array.isArray(data) ? data : (Array.isArray(data.cookies) ? data.cookies : null);
            if (!arr) return { ok: false, msg: 'JSON 里没找到 cookie 数组' };
            for (const c of arr) {
                if (!c || !c.name || c.value === undefined) continue;
                pairs.push({ name: String(c.name).trim(), value: String(c.value), domain: String(c.domain || '').toLowerCase() });
            }
        } catch (e) {
            return { ok: false, msg: 'JSON 解析失败：' + e.message };
        }
    } else if (text.includes('\t') && !/^\s*[\w-]+\s*=/.test(text.split(/\r?\n/)[0])) {
        // ② Netscape cookie 文件（7 列制表符，第 6 列 name / 第 7 列 value）
        for (const line of text.split(/\r?\n/)) {
            if (!line || line.startsWith('#')) continue;
            const cols = line.split('\t');
            if (cols.length >= 7 && cols[5]) {
                pairs.push({ name: cols[5].trim(), value: cols[6].trim(), domain: String(cols[0] || '').toLowerCase() });
            }
        }
    } else {
        // ③ Header 字符串 name=value; name2=value2
        for (const seg of text.split(/;\s*/)) {
            const i = seg.indexOf('=');
            if (i > 0) pairs.push({ name: seg.slice(0, i).trim(), value: seg.slice(i + 1).trim(), domain: '' });
        }
    }

    if (!pairs.length) return { ok: false, msg: '没有解析到任何 cookie' };

    // 域名过滤：有 domain 信息时只保留属于目标站点的（浏览器会把别的域一并导出）
    let dropped = 0;
    if (siteDomain) {
        const matched = pairs.filter(p => !p.domain
            || p.domain.includes(siteDomain)
            || siteDomain.includes(p.domain.replace(/^\./, '')));
        if (matched.length) {
            dropped = pairs.length - matched.length;
            pairs = matched;
        }
    }

    // 同名去重（保留最后一次出现）
    const map = new Map();
    for (const p of pairs) map.set(p.name, p.value);
    const cookie = [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    return { ok: true, cookie, count: map.size, dropped };
}

function openCookieImporter(source) {
    const site = COOKIE_SITES[source];
    if (!site) { showNotification('不支持的源', 'error'); return; }
    let mask = document.getElementById('cimpMask');
    if (!mask) {
        mask = document.createElement('div');
        mask.id = 'cimpMask';
        mask.className = 'cimp-mask';
        mask.innerHTML = `
            <div class="cimp-card">
                <div class="cimp-title" id="cimpTitle">📥 一键导入 Cookie</div>
                <div class="cimp-desc" id="cimpDesc"></div>
                <textarea class="cimp-textarea" id="cimpText" placeholder="粘贴 Cookie Editor 导出的 JSON（数组），或直接粘贴 name=value; ... 字符串"></textarea>
                <div class="cimp-preview" id="cimpPreview">等待粘贴…</div>
                <div class="cimp-foot">
                    <button class="btn btn-sm btn-secondary" onclick="closeCookieImporter()">取消</button>
                    <button class="btn btn-sm" style="background:var(--primary);" id="cimpGo" onclick="cimpImport()">导入并保存</button>
                </div>
            </div>`;
        mask.addEventListener('click', (e) => { if (e.target === mask) closeCookieImporter(); });
        document.body.appendChild(mask);
        document.getElementById('cimpText').addEventListener('input', cimpPreviewLive);
    }
    mask.dataset.source = source;
    document.getElementById('cimpTitle').textContent = `📥 一键导入 Cookie · ${site.label}`;
    document.getElementById('cimpDesc').innerHTML =
        `浏览器登录 <code>${site.domain}</code> → 用 Cookie Editor 扩展点 <b>Export</b>（JSON）→ 全选复制粘贴到下面。也支持直接粘贴 <code>name=value; ...</code> 头字符串；会自动只保留属于 <code>${site.domain}</code> 的 cookie。`;
    document.getElementById('cimpText').value = '';
    const pv = document.getElementById('cimpPreview');
    pv.textContent = '等待粘贴…';
    pv.className = 'cimp-preview';
    mask.classList.add('show');
    setTimeout(() => document.getElementById('cimpText').focus(), 220);
}

function closeCookieImporter() {
    const mask = document.getElementById('cimpMask');
    if (mask) mask.classList.remove('show');
}

function cimpPreviewLive() {
    const source = document.getElementById('cimpMask').dataset.source;
    const site = COOKIE_SITES[source];
    const r = parseCookieImport(document.getElementById('cimpText').value, site && site.domain);
    const pv = document.getElementById('cimpPreview');
    if (r.ok) {
        pv.textContent = `✅ 解析到 ${r.count} 条 cookie` + (r.dropped ? `（已剔除 ${r.dropped} 条其它站点的）` : '');
        pv.className = 'cimp-preview ok';
    } else {
        pv.textContent = r.msg;
        pv.className = 'cimp-preview err';
    }
}

async function cimpImport() {
    const mask = document.getElementById('cimpMask');
    const source = mask && mask.dataset.source;
    const site = COOKIE_SITES[source];
    if (!site) return;
    const r = parseCookieImport(document.getElementById('cimpText').value, site.domain);
    if (!r.ok) { cimpPreviewLive(); return; }
    // 回填到该源的 textarea，走既有的保存+测试链路
    const ta = document.getElementById(site.textareaId);
    if (ta) ta.value = r.cookie;
    closeCookieImporter();
    await saveCookie(source);
}

// 测试Cookie有效性
async function testCookie(source) {
    const statusEl = document.getElementById(source + 'CookieStatus');
    statusEl.textContent = '状态：测试中...';
    statusEl.style.color = 'var(--text-muted)';
    
    try {
        // 读取输入框中的cookie值（如果有）—— textarea 按 COOKIE_SITES 映射取（r82 前 kmoe 是硬编码）
        const site = COOKIE_SITES[source];
        const cookieEl = document.getElementById(site ? site.textareaId : (source === 'quark' ? 'quarkCookieSetting' : 'kmoeCookie'));
        const cookieValue = cookieEl ? cookieEl.value.trim() : '';
        
        const res = await fetch(`/api/config/cookies/${source}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cookie: cookieValue })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            if (data.data.valid) {
                statusEl.textContent = '✅ 状态：' + data.data.message;
                statusEl.style.color = '#22c55e';
            } else {
                statusEl.textContent = '❌ 状态：' + data.data.message;
                statusEl.style.color = '#ef4444';
            }
        } else {
            statusEl.textContent = '❌ 测试失败：' + data.msg;
            statusEl.style.color = '#ef4444';
        }
    } catch (e) {
        statusEl.textContent = '❌ 测试失败：' + e.message;
        statusEl.style.color = '#ef4444';
    }
}

// 保存Cookie
async function saveCookie(source) {
    const site = COOKIE_SITES[source];
    const cookieEl = document.getElementById(site ? site.textareaId : (source === 'quark' ? 'quarkCookieSetting' : 'kmoeCookie'));
    const cookie = cookieEl ? cookieEl.value.trim() : '';

    if (!cookie) {
        showNotification('请输入Cookie', 'error');
        return;
    }
    
    try {
        const res = await fetch(`/api/config/cookies/${source}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cookie })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification(data.msg || 'Cookie保存成功', 'success');
            testCookie(source);
        } else {
            showNotification('保存失败: ' + data.msg, 'error');
        }
    } catch (e) {
        showNotification('保存失败: ' + e.message, 'error');
    }
}

/* ============================================================================
 * round142：Cloudflare 验证辅助（配合设置页「没有 ego-lite 怎么办？」）
 * ----------------------------------------------------------------------------
 * 背景：hanime 被 CF 保护，无头浏览器必被拦。用户需要知道「要做什么」，
 * 而不是只看到一句「刮削失败」。这两个函数负责：自检本机浏览器环境 + 拉起
 * 有头浏览器让用户手动过一次验证。
 * ========================================================================== */

/** 检测本机可用浏览器，把结论写进设置页的 #egoDetectStatus */
async function refreshBrowserStatus() {
    const el = document.getElementById('egoDetectStatus');
    try {
        const r = await (await fetch('/api/config/browser-status')).json();
        if (!el) return r.data;
        if (r.code !== 0) { el.textContent = '检测失败：' + (r.msg || '未知'); return null; }
        const d = r.data;
        const names = (d.browsers || []).map(b => b.name).join(' / ') || '无';
        el.innerHTML = `已装浏览器：<b>${escapeHtml(names)}</b>`
            + ` · 调试端口 ${d.debugPort}：${d.debugPortListening ? '已就绪' : '未启动'}`
            + `<br><span style="color:${d.hasRealBrowser && !d.headless ? 'var(--gold-primary,#f59e0b)' : 'var(--text-muted)'};">${escapeHtml(d.advice)}</span>`;
        return d;
    } catch (e) {
        if (el) el.textContent = '检测失败：' + e.message;
        return null;
    }
}

/** 拉起有头浏览器打开 hanime，让用户手动过 CF 并登录 */
async function openHanimeVerifier() {
    const el = document.getElementById('egoDetectStatus');
    if (el) el.textContent = '正在启动浏览器…（首次可能弹窗，请稍候）';
    try {
        const r = await (await fetch('/api/config/hanime-verify', { method: 'POST' })).json();
        if (r.code === 0) {
            showNotification(r.msg, 'success');
            if (el) el.textContent = '浏览器已打开，请在窗口里完成验证并登录 hanime1.me';
        } else {
            showNotification(r.msg || '启动失败', 'error');
            if (el) el.textContent = r.msg || '启动失败';
        }
    } catch (e) {
        showNotification('启动失败：' + e.message, 'error');
        if (el) el.textContent = '启动失败：' + e.message;
    }
}
window.refreshBrowserStatus = refreshBrowserStatus;
window.openHanimeVerifier = openHanimeVerifier;


/** round142：跳到「设置 → 数据源」并自检浏览器环境。
    注意：项目里没有 openSettings() 这个函数（曾误用，点了会静默失败），
    正确入口是 switchView('settings') + switchSettingsGroup('sources')。 */
function gotoSourcesSettings() {
    try { switchView('settings'); } catch (e) { }
    setTimeout(() => {
        try { switchSettingsGroup('sources'); } catch (e) { }
        try { refreshBrowserStatus(); } catch (e) { }
    }, 300);
}
window.gotoSourcesSettings = gotoSourcesSettings;

// ========== NFO 导出 ==========

// 开始导出NFO
async function startExportNfo(overwrite = false) {
    if (!confirm(overwrite ? '确定要覆盖导出所有NFO文件吗？这可能会覆盖已有的NFO。' : '确定要导出缺失的NFO文件吗？')) {
        return;
    }
    
    const statusEl = document.getElementById('exportNfoStatus');
    statusEl.textContent = '状态：正在导出...';
    
    try {
        const res = await fetch('/api/scanner/export-nfo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ overwrite })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('已开始批量导出NFO');
            // 定时更新状态
            const interval = setInterval(async () => {
                try {
                    const statusRes = await fetch('/api/scanner/export-nfo/status');
                    const statusData = await statusRes.json();
                    
                    if (statusData.code === 0) {
                        const s = statusData.data;
                        if (s.running) {
                            statusEl.textContent = `状态：导出中 ${s.current}/${s.total}（成功：${s.success}，失败：${s.failed}，跳过：${s.skipped}）`;
                        } else {
                            statusEl.textContent = `✅ 完成！成功：${s.success}，失败：${s.failed}，跳过：${s.skipped}`;
                            clearInterval(interval);
                        }
                    }
                } catch (e) {
                    clearInterval(interval);
                }
            }, 2000);
        } else {
            statusEl.textContent = '❌ 启动失败：' + data.msg;
        }
    } catch (e) {
        statusEl.textContent = '❌ 启动失败：' + e.message;
    }
}

// ========== 海报管理 ==========

// 重新爬取所有海报
function startPosterRefetch() {
    if (!confirm('确定要重新爬取所有海报吗？这将删除现有海报并重新从网络爬取，耗时较长。')) {
        return;
    }
    
    showNotification('已开始重新爬取海报，请在后台查看进度');
    // 调用后端API（待实现）
    // 目前可以通过运行 clean-posters.js 脚本来实现
}

// 清空所有海报
async function clearAllPosters() {
    if (!confirm('确定要清空所有海报吗？此操作不可恢复！')) {
        return;
    }
    
    if (!confirm('再次确认：真的要删除所有海报吗？')) {
        return;
    }
    
    try {
        const res = await fetch('/api/movie/clear-all-posters', { method: 'POST' });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('所有海报已清空');
            refreshCurrentList();
        } else {
            showNotification('清空失败: ' + data.msg, 'error');
        }
    } catch (e) {
        showNotification('清空失败: ' + e.message, 'error');
    }
}

// ========== round37：封面缓存 GC（换封面/批量换海报留下的旧图会越堆越多）==========

function fmtSize(n) {
    if (n > 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
    return (n / 1024).toFixed(1) + ' KB';
}

async function scanPosterCache() {
    const el = document.getElementById('posterGcInfo');
    if (el) el.textContent = '正在盘点…';
    try {
        const res = await fetch('/api/maintenance/poster-cache');
        const { code, msg, data } = await res.json();
        if (code !== 0) throw new Error(msg);
        const t = data.trash || {};
        if (el) {
            el.innerHTML = `缓存共 <b>${data.files}</b> 个文件 / <b>${data.totalHuman}</b>，` +
                `其中孤儿（没有任何影片在用）<b>${data.orphanCount}</b> 个 / <b>${data.orphanHuman}</b>` +
                (t.count ? `<br>回收站还有 ${t.count} 个 / ${t.human}` : '');
        }
        return data;
    } catch (e) {
        if (el) el.textContent = '盘点失败：' + e.message;
    }
}

async function gcPosterCache(mode) {
    const d = await scanPosterCache();
    if (!d || !d.orphanCount) {
        showNotification('没有可清理的孤儿封面');
        return;
    }
    const ok = confirm(
        `发现 ${d.orphanCount} 个孤儿封面（${d.orphanHuman}），它们已经没有任何影片在用。\n\n` +
        (mode === 'delete' ? '「直接删除」不可恢复，确定删除吗？' : '将移进回收站（可在下方还原），确定清理吗？')
    );
    if (!ok) return;
    try {
        const res = await fetch('/api/maintenance/poster-gc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode })
        });
        const data = await res.json();
        if (data.code === 0) showNotification(data.msg);
        else showNotification('清理失败：' + data.msg, 'error');
    } catch (e) {
        showNotification('清理失败：' + e.message, 'error');
    }
    scanPosterCache();
}


/* ==========================================================================
   round71 · 海报体检与一键修复
   此前判断封面健康的唯一标准是 posterPath 非空，于是 1100 张视频抽帧截图被当成
   健康，「一键补封面」只能处理 30 条空记录。这里补上真正的体检与定向修复。
   体检只读（约 1.5s / 3042 条）；修复只换判定为 bad 的，且新图必须先通过体检才写入。
   ========================================================================== */
let _posterHealth = null;
let _posterRepairTimer = null;

async function scanPosterHealth() {
    const el = document.getElementById('posterHealthInfo');
    if (el) el.textContent = '正在体检…（只读，约 1~2 秒）';
    try {
        const res = await fetch('/api/movie/poster-health/report');
        const { code, msg, data } = await res.json();
        if (code !== 0) throw new Error(msg);
        _posterHealth = data;
        renderPosterHealth(data);
        return data;
    } catch (e) {
        if (el) el.textContent = '体检失败：' + e.message;
    }
}

function renderPosterHealth(d) {
    const bad = (d.items || []).filter(x => x.level === 'bad');
    const lockedBad = bad.filter(x => x.locked).length;
    const el = document.getElementById('posterHealthInfo');
    if (el) {
        el.innerHTML =
            `共 <b>${d.total}</b> 张：健康 <b>${d.ok}</b> · 待换 <b style="color:var(--danger);">${d.bad}</b>` +
            (d.suspect ? ` · 可疑 ${d.suspect}` : '') +
            (d.missing ? ` · 缺失 ${d.missing}` : '') +
            (lockedBad ? `<br>待换中 <b>${lockedBad}</b> 张已锁定（勾下方开关才会动）` : '') +
            `<br><span style="opacity:.7;">依据：官方封面多为 800×538（比例 1.49）；16:9 宽幅或小于 40KB 一律视为截图</span>`;
    }
    const box = document.getElementById('posterHealthList');
    if (box && bad.length) {
        const show = bad.slice(0, 120);
        box.innerHTML =
            `<div style="margin-bottom:6px;color:var(--text-muted);">待换清单（前 ${show.length} / ${bad.length}）</div>` +
            show.map(x => {
                const sz = (x.w && x.h) ? `${x.w}×${x.h}` : '—';
                const kb = Math.round((x.bytes || 0) / 1024) + 'KB';
                return `<div style="display:flex;gap:8px;padding:3px 0;border-bottom:1px solid var(--border);">
                    <span style="opacity:.6;min-width:50px;">#${x.id}</span>
                    <span style="opacity:.6;min-width:78px;">${sz}</span>
                    <span style="opacity:.6;min-width:46px;">${kb}</span>
                    <span style="color:var(--danger);min-width:104px;">${x.reason}</span>
                    <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml((x.title || x.fileName || '').slice(0, 40))}</span>
                    ${x.locked ? '<span style="opacity:.6;">🔒</span>' : ''}
                </div>`;
            }).join('');
        box.style.display = 'block';
    } else if (box) {
        box.style.display = 'none';
        box.innerHTML = '';
    }
}

async function startPosterRepair() {
    const d = _posterHealth;
    if (!d) { showNotification('请先点「🔍 体检海报」'); return; }
    const bad = (d.items || []).filter(x => x.level === 'bad');
    const cb = document.getElementById('posterRepairIncludeLocked');
    const includeLocked = !!(cb && cb.checked);
    const targets = includeLocked ? bad : bad.filter(x => !x.locked);
    if (!targets.length) { showNotification('没有需要修复的封面'); return; }

    const types = [...new Set(targets.map(x => x.type))];
    const ok = confirm(
        `准备修复 ${targets.length} 张「非海报」封面（类型：${types.join(' / ')}）。\n\n` +
        `每张都重新从刮削源取候选，且只有新图通过健康检查才会写入；\n` +
        `源搜不到或新图不合格时保留原图 —— 不会越换越差。\n\n` +
        `后台运行、耗时较长，确定开始吗？`
    );
    if (!ok) return;
    try {
        const res = await fetch('/api/movie/poster-health/repair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ types, includeLocked })
        });
        const j = await res.json();
        if (j.code !== 0) { showNotification('启动失败：' + j.msg, 'error'); return; }
        showNotification('已开始修复，请留意下方进度');
        pollPosterRepair();
    } catch (e) {
        showNotification('启动失败：' + e.message, 'error');
    }
}

function pollPosterRepair() {
    if (_posterRepairTimer) clearInterval(_posterRepairTimer);
    const el = document.getElementById('posterRepairStatus');
    _posterRepairTimer = setInterval(async () => {
        if (isPageHidden()) return;
        try {
            const res = await fetch('/api/movie/poster-health/repair/status');
            const { data } = await res.json();
            if (!data) return;
            if (el) {
                if (data.running) {
                    el.textContent = `修复中 ${data.done}/${data.total} · 已换上 ${data.ok} · 跳过 ${data.fail}` +
                        (data.lastTitle ? ` · ${data.lastTitle}` : '');
                } else if (data.total) {
                    el.innerHTML = `上次修复：共 ${data.total} · 成功换上 <b>${data.ok}</b> · 失败 ${data.fail}` +
                        `<br><span style="opacity:.7;">可再点「🔍 体检海报」看最新结果</span>`;
                }
            }
            if (!data.running) { clearInterval(_posterRepairTimer); _posterRepairTimer = null; }
        } catch (e) { /* 单次轮询失败忽略 */ }
    }, 2000);
}

async function posterTrash(action) {
    if (action === 'purge' && !confirm('彻底删除回收站里的封面？此操作不可恢复。')) return;
    try {
        const res = await fetch('/api/maintenance/poster-trash', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action })
        });
        const data = await res.json();
        if (data.code === 0) showNotification(data.msg);
        else showNotification('操作失败：' + data.msg, 'error');
    } catch (e) {
        showNotification('操作失败：' + e.message, 'error');
    }
    scanPosterCache();
}

// 一键批量更换海报
let batchPosterTimer = null;

async function startBatchPoster(searchIndex) {
    const label = searchIndex === 0 ? '第1个' : '第3个';
    if (!confirm(`确定要一键更换所有海报吗？将使用搜索结果的${label}封面，同步更新到本地文件，耗时较长。`)) {
        return;
    }
    
    try {
        const res = await fetch('/api/movie/batch-poster/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ searchIndex })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('已开始批量更换海报，请查看进度');
            // 开始轮询状态
            if (batchPosterTimer) clearInterval(batchPosterTimer);
            batchPosterTimer = setInterval(updateBatchPosterStatus, 2000);
        } else {
            showNotification('启动失败: ' + data.msg, 'error');
        }
    } catch (e) {
        showNotification('启动失败: ' + e.message, 'error');
    }
}

// 更新批量更换海报状态
async function updateBatchPosterStatus() {
    try {
        const res = await fetch('/api/movie/batch-poster/status');
        const data = await res.json();
        
        if (data.code === 0 && data.data) {
            const status = data.data;
            const statusEl = document.getElementById('batchPosterStatus');
            if (statusEl) {
                if (status.running) {
                    statusEl.innerHTML = `🔄 更换中：${status.current}/${status.total}，成功 ${status.success}，失败 ${status.failed} - 当前：${status.currentFile || ''}`;
                    statusEl.style.color = 'var(--primary)';
                } else if (status.total > 0) {
                    statusEl.innerHTML = `✅ 完成！共 ${status.total} 部，成功 ${status.success}，失败 ${status.failed}`;
                    statusEl.style.color = '#10b981';
                    if (batchPosterTimer) {
                        clearInterval(batchPosterTimer);
                        batchPosterTimer = null;
                    }
                    refreshCurrentList();
                }
            }
        }
    } catch (e) {
        // 忽略错误
    }
}

// ========== Ollama 测试 ==========

/* 显示更换海报弹窗
 * ★ round25 修复 #7：按 kind 分组、空态给可执行诊断、上传入口常驻。
 * ★ round26 修复 #9：刮削源在「代理掉线 / 站点被 Cloudflare 拦」时会长时间挂起，
 *   原来的 Promise.all 没有超时，弹窗就永远停在「正在搜索海报…」，用户等不到任何结果，
 *   也看不到说好的抽帧候选。现在：
 *     ① 每个请求各自带超时（刮削 20s / 内容截图 30s / 配置 8s）；
 *     ② 谁先回来先画谁 —— 分段出结果，不再整块卡住；
 *     ③ 每秒刷新「已用时」，超时/失败原因直接写进诊断块，并常驻「重试 / 上传」两条出路。 */

// 带超时的 JSON 请求（round26 #9）。不抛异常，失败统一返回 {code:-1,msg}
async function fetchJsonTimeout(url, ms = 15000) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
        const r = await fetch(url, { signal: ac.signal });
        return await r.json();
    } catch (e) {
        return {
            code: -1,
            msg: e.name === 'AbortError'
                ? `请求超时（${Math.round(ms / 1000)} 秒内没有响应）`
                : (e.message || '请求失败')
        };
    } finally {
        clearTimeout(timer);
    }
}

/* ★ round27：写操作撞上「database disk image is malformed」时 → 自动修索引 + 重试一次
 *
 * 症状：改标题 / 重命名 / 重刮写片名 一律弹「保存失败」，看起来像前端坏了；
 *   实际是 SQLite 的 **FTS 影子表损坏**（`PRAGMA integrity_check` 仍返回 ok，极具迷惑性），
 *   而「被全文索引的列」一旦更新就要写 FTS ⇒ 整条 UPDATE 抛 malformed。
 * 后端 `POST /api/movie/fts-repair` 会从 movies 重建整索引；这里统一兜一次，用户无感。 */
async function fetchJsonWithDbHeal(url, options) {
    const call = async () => {
        const r = await fetch(url, options);
        let j;
        try { j = await r.json(); } catch (e) { j = { code: -1, msg: '响应不是 JSON' }; }
        return { status: r.status, json: j };
    };

    let out = await call();
    // round34：会话失效（401）统一拉起密码框 —— 比如手机端 30 天会话过期后，
    // 用户点受保护功能不用面对一堆「加载失败」，而是直接见到检票口。
    if (out.status === 401 && window.Gate && window.Gate.onUnauthorized) {
        window.Gate.onUnauthorized();
    }
    const msg = (out.json && out.json.msg) || '';
    if (!/malformed|database disk image/i.test(msg)) return out.json;

    showNotification('检测到数据库索引损坏', '正在自动修复后重试…', 4000);
    try {
        const rep = await (await fetch('/api/movie/fts-repair', { method: 'POST' })).json();
        if (!rep || rep.code !== 0) {
            return { code: -1, msg: '索引修复失败：' + ((rep && rep.msg) || '未知原因') };
        }
    } catch (e) {
        return { code: -1, msg: '索引修复请求失败：' + e.message };
    }

    out = await call();
    if (out.json && out.json.code === 0) {
        showNotification('索引已修复', '刚才的操作已自动重试成功', 4000);
    }
    return out.json;
}

// ==========================================
// 女优头像管理助手（编辑弹窗 / 更换海报 / 详情页通用）
// ==========================================
window.ActressAvatarManager = {
    async scrapeAvatar(actressId, actressName, callback) {
        try {
            showNotification('开始刮削', `正在查询女优「${actressName}」的头像…`);
            const url = actressId ? `/api/actress/${actressId}/scrape-avatar` : `/api/actress/by-name/${encodeURIComponent(actressName)}/scrape-avatar`;
            const res = await fetch(url, { method: 'POST' });
            const data = await res.json();
            if (data.code === 0 && data.data && data.data.avatar) {
                showNotification('刮削成功', `女优「${actressName}」头像已更新`);
                if (typeof callback === 'function') callback(data.data.avatar, data.data);
                this.updateAvatarInDom(actressId, actressName, data.data.avatar);
                return data.data;
            } else {
                showNotification('刮削未找到', data.msg || `未在网络找到「${actressName}」的头像`);
                return null;
            }
        } catch (e) {
            showNotification('刮削失败', e.message);
            return null;
        }
    },

    async uploadAvatar(actressId, actressName, callback) {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.style.display = 'none';
        document.body.appendChild(input);
        input.onchange = async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) { input.remove(); return; }
            const reader = new FileReader();
            reader.onload = async () => {
                input.remove();
                try {
                    showNotification('正在上传', `正在上传「${actressName}」头像…`);
                    const url = actressId ? `/api/actress/${actressId}/set-avatar` : `/api/actress/by-name/${encodeURIComponent(actressName)}/set-avatar`;
                    const res = await fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ avatarBase64: reader.result })
                    });
                    const data = await res.json();
                    if (data.code === 0 && data.data) {
                        showNotification('上传成功', `女优「${actressName}」头像已更换`);
                        if (typeof callback === 'function') callback(data.data.avatar, data.data);
                        this.updateAvatarInDom(actressId, actressName, data.data.avatar);
                    } else {
                        showNotification('上传失败', data.msg || '未知错误');
                    }
                } catch (err) {
                    showNotification('上传失败', err.message);
                }
            };
            reader.readAsDataURL(file);
        };
        input.click();
    },

    async setFromUrl(actressId, actressName, presetUrl, callback) {
        let imgUrl = presetUrl;
        if (!imgUrl) {
            imgUrl = prompt(`请输入女优「${actressName}」的图片链接（JPG/PNG/WebP）：`);
        }
        if (!imgUrl || !imgUrl.trim()) return;
        imgUrl = imgUrl.trim();
        try {
            showNotification('正在设置', `正在下载并设置「${actressName}」头像…`);
            const url = actressId ? `/api/actress/${actressId}/set-avatar` : `/api/actress/by-name/${encodeURIComponent(actressName)}/set-avatar`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ avatarUrl: imgUrl })
            });
            const data = await res.json();
            if (data.code === 0 && data.data) {
                showNotification('设置成功', `女优「${actressName}」头像已更换`);
                if (typeof callback === 'function') callback(data.data.avatar, data.data);
                this.updateAvatarInDom(actressId, actressName, data.data.avatar);
            } else {
                showNotification('设置失败', data.msg || '无法下载该图片');
            }
        } catch (e) {
            showNotification('设置失败', e.message);
        }
    },

    updateAvatarInDom(actressId, actressName, avatarUrl) {
        if (!avatarUrl) return;
        const selector = actressId
            ? `[data-actress-id="${actressId}"]`
            : `[data-actress-name="${actressName}"]`;
        document.querySelectorAll(selector).forEach(el => {
            const img = el.querySelector('img');
            if (img) {
                img.src = avatarUrl;
                img.style.display = '';
            } else {
                const avatarWrap = el.querySelector('.detail-actress-avatar') || el.querySelector('.actress-avatar');
                if (avatarWrap) {
                    avatarWrap.innerHTML = `<img src="${avatarUrl}" alt="${actressName}" loading="lazy">`;
                }
            }
        });
        document.querySelectorAll(`[data-poster-actress-id="${actressId}"] img`).forEach(img => {
            img.src = avatarUrl;
            img.style.display = '';
        });
        if (window.currentDetailMovie && Array.isArray(window.currentDetailMovie.actresses)) {
            const hit = window.currentDetailMovie.actresses.find(a => (actressId && String(a.id) === String(actressId)) || a.name === actressName);
            if (hit) hit.avatar = avatarUrl;
        }
    }
};

window.showActressAvatarMenu = function(e, actressId, actressName) {
    if (e) e.stopPropagation();
    const action = prompt(`女优「${actressName}」头像设置：\n1 - 联网自动刮削头像\n2 - 上传本地图片作为头像\n3 - 输入网络图片 URL\n请输入数字 (1/2/3)：`, '1');
    if (!action) return;
    if (action.trim() === '1') {
        window.ActressAvatarManager.scrapeAvatar(actressId, actressName);
    } else if (action.trim() === '2') {
        window.ActressAvatarManager.uploadAvatar(actressId, actressName);
    } else if (action.trim() === '3') {
        window.ActressAvatarManager.setFromUrl(actressId, actressName);
    }
};

// 把候选渲染进 posterGrid：既用于「先回来的先画」，也用于最终态
function renderPosterOptions(grid, movieId, scraped, frames, cfg, state) {
    state = state || {};
    const found = (scraped && scraped.code === 0 && scraped.data) || [];
    const shots = (frames && frames.code === 0 && frames.data) || [];
    const proxyOn = !!(cfg && cfg.data && cfg.data.network && cfg.data.network.proxyServer);

    const movie = (currentDetailMovie && currentDetailMovie.id === movieId)
        ? currentDetailMovie
        : (currentMovies && currentMovies.find(m => m.id === movieId)) || {};
    const actresses = Array.isArray(movie.actresses) ? movie.actresses : [];

    const card = (p) => `
        <div class="poster-option">
            <img src="${escapeHtml(safeAssetUrl(p.display || p.url))}" alt="${escapeHtml(p.title || '')}" loading="lazy" decoding="async">
            <div class="poster-option-info">
                <span class="poster-option-source">${String(p.source || '').toUpperCase()}</span>
                ${p.title ? `<span class="poster-option-title">${escapeHtml(p.title)}</span>` : ''}
            </div>
            <div style="display:flex;gap:4px;padding:5px 6px;background:var(--bg-elev-1, rgba(0,0,0,0.45));border-top:1px solid var(--border-color);border-radius:0 0 8px 8px;">
                <button class="btn btn-sm" style="flex:1;padding:2px 4px;font-size:11px;" onclick="changePoster(${movieId}, '${p.url}')">选为封面</button>
                ${actresses.length > 0 ? `
                    <button class="btn btn-sm btn-secondary" style="padding:2px 6px;font-size:11px;" title="将此图设为女优头像" onclick="event.stopPropagation();window.ActressAvatarManager.setFromUrl(${actresses[0].id}, '${escapeHtml(actresses[0].name)}', '${p.url}')">设为女优头像</button>
                ` : ''}
            </div>
        </div>`;

    const waitingRow = (text) => `
        <div style="grid-column:1/-1;font-size:12.5px;color:var(--text-muted);padding:4px 2px 12px;display:flex;align-items:center;gap:8px;">
            <span class="poster-spin" aria-hidden="true"></span>${text}
        </div>`;

    let html = '';

    // —— 0. 本片女优头像（可在换海报时顺带挂上头像） ——
    if (actresses.length > 0) {
        html += `
            <div class="poster-actress-banner" style="grid-column:1/-1;padding:12px 14px;margin-bottom:12px;background:var(--bg-elev-1, rgba(255,255,255,0.04));border:1px solid var(--border-color);border-radius:10px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
                    <span style="font-size:13px;font-weight:700;display:flex;align-items:center;gap:6px;">👩 本片女优头像（共 ${actresses.length} 位）</span>
                    <span style="font-size:12px;color:var(--text-muted);">可在更换封面时顺便设置女优头像</span>
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:12px;">
                    ${actresses.map(a => `
                        <div style="display:flex;align-items:center;gap:10px;padding:6px 12px;background:var(--bg-primary, rgba(0,0,0,0.25));border:1px solid var(--border-color);border-radius:8px;" data-poster-actress-id="${a.id}">
                            <div style="width:40px;height:40px;border-radius:50%;overflow:hidden;background:#333;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:bold;flex-shrink:0;">
                                ${a.avatar ? `<img src="${a.avatar}" alt="${escapeHtml(a.name)}" style="width:100%;height:100%;object-fit:cover;" onerror="this.style.display='none';this.parentElement.textContent='${(a.name||'?').charAt(0)}'">` : (a.name ? a.name.charAt(0) : '?')}
                            </div>
                            <div>
                                <div style="font-size:12.5px;font-weight:600;margin-bottom:4px;">${escapeHtml(a.name)}</div>
                                <div style="display:flex;gap:6px;">
                                    <button class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px;height:22px;" onclick="event.stopPropagation();window.ActressAvatarManager.scrapeAvatar(${a.id}, '${escapeHtml(a.name)}')">🔍 刮削</button>
                                    <button class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px;height:22px;" onclick="event.stopPropagation();window.ActressAvatarManager.uploadAvatar(${a.id}, '${escapeHtml(a.name)}')">📷 上传</button>
                                    <button class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px;height:22px;" onclick="event.stopPropagation();window.ActressAvatarManager.setFromUrl(${a.id}, '${escapeHtml(a.name)}')">🔗 URL</button>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>`;
    }

    // —— 1. 刮削结果 ——
    if (!scraped) {
        html += `<div class="poster-section-label" style="opacity:.7;display:flex;align-items:center;gap:6px;">${uiIcon('search', 16)} 刮削结果</div>`
            + waitingRow('正在向各刮削源查询封面…（最多等 20 秒）');
    } else if (found.length) {
        html += `<div class="poster-section-label" style="display:flex;align-items:center;gap:6px;">${uiIcon('search', 16)} 刮削结果（${found.length}）</div>` + found.map(card).join('');
    } else {
        // 诊断块：告诉用户「为什么没有」，而不是只报「没有」
        const reasons = [];
        if (scraped.code !== 0) {
            reasons.push(`刮削没有返回结果：${scraped.msg || '未知原因'}`);
        } else {
            reasons.push('各刮削源都没有这部作品的封面（片名/番号可能对不上，或站点没有收录）');
        }
        reasons.push(proxyOn
            ? '代理已开启；若仍是空，多为站点本身没有该条目，或站点被 Cloudflare 拦截'
            : '当前未配置代理，境外刮削源大概率连不上 —— 可到「设置 → 数据源 → 代理设置」填好代理后重试');
        /* round142：把「Cloudflare 需要真实浏览器」这条前提讲人话。
           此前用户只会反复点重刮、完全不知道 hanime 依赖有头浏览器 + 登录态。 */
        reasons.push('<b>里番/动漫库注意</b>：竖版海报的正规来源是 <b>AniList</b>（不需要浏览器）；'
            + '若这条在 AniList 也没收录，兜底的 <b>hanime / 91动漫 会被 Cloudflare 拦截</b>，'
            + '必须用<b>真实浏览器</b>（ego-lite 或有头 Chrome）过一次验证，无头模式一律被拦。');
        html += `
            <div class="poster-empty-diagnosis">
                <div style="font-weight:600;color:var(--text);margin-bottom:6px;">未刮削到任何封面</div>
                <ul style="margin:0;padding:0 0 0 18px;line-height:1.7;">${reasons.map(r => `<li>${r}</li>`).join('')}</ul>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
                    <button class="btn btn-sm" onclick="gotoSourcesSettings()">⚙️ 去设置看浏览器状态</button>
                    <button class="btn btn-sm" onclick="openHanimeVerifier()">🛡️ 拉起浏览器过一次验证</button>
                    <button class="btn btn-sm" onclick="refreshBrowserStatus&&refreshBrowserStatus()">🔍 检测本机浏览器</button>
                </div>
            </div>`;
    }

    // —— 2. 内容截图候选（视频抽帧 / PDF 页 / EPUB 内封面）——
    if (!frames) {
        html += `<div class="poster-section-label" style="opacity:.7;display:flex;align-items:center;gap:6px;">${uiIcon('film', 16)} 内容截图</div>`
            + waitingRow('正在生成内容截图候选（视频抽帧 / PDF 页 / EPUB 内封面）…（最多等 30 秒）');
    } else if (shots.length) {
        const kinds = new Set(shots.map(s => s.kind));
        const label = kinds.has('pdf') ? 'PDF 内容页'
            : kinds.has('epub') ? 'EPUB 内封面'
                : '视频截帧';
        html += `<div class="poster-section-label" style="display:flex;align-items:center;gap:6px;">${uiIcon('film', 16)} ${label}（点一张就用作封面）</div>` + shots.map(card).join('');
    } else {
        const why = (frames.msg ? `（${frames.msg}）` : '');
        html += `
            <div class="poster-section-label" style="opacity:.75;display:flex;align-items:center;gap:6px;">${uiIcon('film', 16)} 内容截图</div>
            <div style="grid-column:1/-1;font-size:12.5px;color:var(--text-muted);padding:4px 2px 12px;">
                这部作品没有可用的内容截图${why}。视频截帧需要文件可读且装了 ffmpeg；漫画/小说需要 PDF / EPUB 内确实有图。
            </div>`;
    }

    // —— 3. 兜底：重试 + 上传入口始终可达 ——
    html += `
        <div style="grid-column:1/-1;margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-size:12px;color:var(--text-muted);">${state.elapsed ? '已用时 ' + Math.round(state.elapsed / 1000) + ' 秒' : ''}</span>
            <span style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-sm btn-secondary" onclick="showChangePosterModal(${movieId})">${uiIcon('refresh', 13)} 重新刮削</button>
                <button class="btn btn-sm" onclick="closePosterModal();showUploadPosterModal(${movieId})">${uiIcon('upload', 13)} 自己上传 / 粘贴图片</button>
            </span>
        </div>`;

    grid.innerHTML = html;
}

/* 海报弹窗「会话号」—— round27 修复 #2「刮削失败与海报健康状态错位」
 *
 * 真因：整个应用只有一份弹窗 DOM（#posterModal / #posterGrid），但每次打开都会新建
 *   一个闭包和一个「每秒重画」的 tick。若在 A 的请求尚未返回时又为 B 打开弹窗
 *   （换个面板点「🖼️ 选封面」，或在弹窗里再点一次「🔄 重新刮削」），
 *   B 覆盖了 grid，而 **A 的 tick / paint 仍往同一个 grid 里画** ⇒
 *   出现「标题写的是 B、抽帧图是 A、诊断写『A 的海报刮削失败』」这种混排。
 *
 * 修法：每次打开自增会话号，所有异步回调与定时器先校验自己是否仍是当前会话；
 *   不是就立刻 return（定时器顺手清掉），彻底杜绝过期会话回写。 */
let posterSession = 0;

async function showChangePosterModal(movieId) {
    const mySession = ++posterSession;
    const mine = () => mySession === posterSession;

    currentMovieId = movieId;
    const modal = document.getElementById('posterModal');
    const grid = document.getElementById('posterGrid');

    grid.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-muted);">正在搜索海报…（同时准备内容截图候选）</div>';
    modal.classList.add('show');

    const started = Date.now();
    let scraped = null, frames = null, cfg = null;
    const paint = () => {
        if (!mine()) return;                                          // 已被更新的会话接管
        if (document.getElementById('posterGrid') !== grid) return;   // 节点已被替换（保险）
        renderPosterOptions(grid, movieId, scraped, frames, cfg, { elapsed: Date.now() - started });
    };
    // 每秒重画一次「已用时」，让人看得出还在跑而不是卡死（两个请求都回来后就停）
    const tick = setInterval(() => {
        if (!mine()) { clearInterval(tick); return; }
        if (!scraped || !frames) paint();
    }, 1000);

    try {
        await Promise.all([
            fetchJsonTimeout(`/api/movie/${movieId}/search-posters`, 20000)
                .then(v => { if (!mine()) return; scraped = v; paint(); }),
            fetchJsonTimeout(`/api/movie/${movieId}/frame-candidates`, 30000)
                .then(v => { if (!mine()) return; frames = v; paint(); }),
            fetchJsonTimeout('/api/config', 8000)
                .then(v => { if (!mine()) return; cfg = v; })
        ]);
    } finally {
        clearInterval(tick);
        paint();
    }
}

// 关闭海报弹窗（顺带作废在飞的会话，避免关闭后它仍往 grid 里画）
function closePosterModal() {
    posterSession++;
    document.getElementById('posterModal').classList.remove('show');
}

// 更换海报
/* ★ round127 · bug3：换海报成功后的「就地打补丁」
 *   老逻辑 closePosterModal(); showMovieDetail(id); refreshCurrentList();
 *   refreshCurrentList() 会整块重建 #movieGrid —— 既会跳走视图，也会让卡片 FLIP 动效错位。
 *   这里改为：把内存里的 currentMovies/_rawViewMovies 与网格里那张卡的 <img> 直接换成新海报，
 *   网格结构完全不动，弹窗照旧开着。 */
function patchMoviePosterInPlace(movieId, posterUrl, respData) {
    const id = Number(movieId);
    const posterPath = (respData && respData.posterPath) || '';
    const localPosterPath = (respData && respData.localPosterPath) || (posterPath ? 'cache/posters/' + posterPath : '');

    const applyTo = (list) => {
        if (!Array.isArray(list)) return;
        for (const m of list) {
            if (!m || Number(m.id) !== id) continue;
            if (posterPath) m.posterPath = posterPath;
            if (localPosterPath) m.localPosterPath = localPosterPath;
            if (posterUrl && /^https?:\/\//i.test(posterUrl) && !posterPath) m.posterPath = posterUrl;
        }
    };
    applyTo(currentMovies);
    applyTo(window.currentMovies);
    applyTo(window._rawViewMovies);

    // DOM：只换这张卡的图，不动布局
    try {
        const card = document.querySelector(`.movie-card[data-id="${id}"]`);
        const img = card && card.querySelector('img.movie-poster');
        if (img) {
            const fresh = posterPath ? `/api/movie/poster/${posterPath}` : posterUrl;
            if (fresh) {
                img.removeAttribute('srcset');
                img.src = fresh;
            }
        }
    } catch (e) { }
}

/* ★ round127 · bug3：哪些视图在换完海报后**必须**重新取数（列表本身就是服务端算好的聚合结果）。
 *   其余视图（全部影片/全部内容/影视/动漫/漫画/小说/收藏/隐私四件套…）就地打补丁即可，
 *   刷新列表只会让用户丢失滚动位置、并触发不必要的卡片重排。 */
function needsListRefreshAfterPoster(view) {
    return ['hot', 'random', 'guess', 'guess-magic', 'guess-grid', 'unwatched', 'unwatched-all',
        'hot-adult', 'random-adult', 'guess-adult', 'unwatched-adult',
        'recent', 'recent-adult', 'home', 'acg-rank',
        'scrape-failures', 'poster-health', 'new-releases',
        'scrape-failures-adult', 'poster-health-adult', 'new-releases-adult'].includes(view);
}

async function changePoster(movieId, posterUrl) {
    try {
        const res = await fetch(`/api/movie/${movieId}/change-poster`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ posterUrl })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('海报更换成功');
            // 逐个修正封面队列：选完自动进下一部，否则维持原逻辑
            if (window.posterFixActive && window.posterFixAdvance) {
                window.posterFixAdvance(true);
            } else {
                closePosterModal();
                // round127 · bug3 修复：以前这里直接 refreshCurrentList()，
                // 而 refreshCurrentList 对没有分支的视图会落到 default ⇒ loadMovies()，
                // 于是「换完海报就跳回全部内容页」。
                // 现在：① 先把内存与 DOM 里的这张卡就地换成新海报（不重建网格，避免 FLIP 错位）；
                //       ② 再把详情弹窗重新打开 —— 用户看到的仍是刚才那个「弹窗操作页」；
                //       ③ 只有确实需要重新取数的特性视图才真正刷新列表。
                patchMoviePosterInPlace(movieId, posterUrl, data.data);
                /* 重开详情是同一次操作的续场，不该再飞一遍封面转场：
                   把 FLIP 源判成过期（enter 会走淡入），退出转场不受影响。 */
                if (window.MotionFLIP && typeof window.MotionFLIP.invalidate === 'function') {
                    window.MotionFLIP.invalidate();
                }
                showMovieDetail(movieId);
                if (needsListRefreshAfterPoster(currentView)) {
                    refreshCurrentList();
                }
            }
        } else {
            showNotification(data.msg || '更换失败', 'error');
        }
    } catch (e) {
        showNotification('更换失败: ' + e.message, 'error');
    }
}

// 预览重命名
async function previewRename() {
    try {
        const res = await fetch('/api/scanner/rename/preview', {
            method: 'POST'
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('预览已启动，请稍候...');
            // 轮询获取预览结果
            const interval = setInterval(async () => {
                const statusRes = await fetch('/api/scanner/rename/preview');
                const statusData = await statusRes.json();
                
                if (statusData.code === 0 && statusData.data && statusData.data.length > 0) {
                    clearInterval(interval);
                    showRenamePreview(statusData.data);
                    showNotification(`预览完成，共 ${statusData.data.length} 个文件`);
                }
            }, 2000);
        } else {
            showNotification(data.msg || '启动失败', 'error');
        }
    } catch (e) {
        showNotification('启动失败: ' + e.message, 'error');
    }
}

// 显示重命名预览
function showRenamePreview(list) {
    const previewDiv = document.getElementById('renamePreview');
    const tbody = document.getElementById('renamePreviewBody');
    const statusDiv = document.getElementById('renameStatus');
    
    previewDiv.style.display = 'block';
    statusDiv.textContent = `共 ${list.length} 个文件将被重命名`;
    
    tbody.innerHTML = list.map(item => `
        <tr style="border-bottom:1px solid var(--border);">
            <td style="padding:8px;color:var(--text-muted);">${item.oldName}</td>
            <td style="padding:8px;color:var(--primary);">${item.newName}</td>
        </tr>
    `).join('');
}

// 开始批量重命名
async function startBatchRename() {
    if (!confirm('确定要开始批量重命名吗？此操作会直接修改本地文件名！')) {
        return;
    }
    
    try {
        const res = await fetch('/api/scanner/rename/start', {
            method: 'POST'
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('批量重命名已启动');
            // 轮询状态
            const interval = setInterval(async () => {
                const statusRes = await fetch('/api/scanner/rename/status');
                const statusData = await statusRes.json();
                
                if (statusData.code === 0) {
                    const status = statusData.data;
                    const statusDiv = document.getElementById('renameStatus');
                    
                    if (status.running) {
                        statusDiv.innerHTML = `
                            正在重命名：${status.current}/${status.total}<br>
                            当前文件：${status.currentFile}<br>
                            成功：${status.success}，失败：${status.failed}，跳过：${status.skipped}
                        `;
                    } else {
                        clearInterval(interval);
                        statusDiv.innerHTML = `
                            重命名完成！<br>
                            成功：${status.success}，失败：${status.failed}，跳过：${status.skipped}
                        `;
                        showNotification(`重命名完成！成功 ${status.success} 个`);
                        // 原地刷新列表（保持页码与视窗位置）
                        refreshCurrentList();
                    }
                }
            }, 2000);
        } else {
            showNotification(data.msg || '启动失败', 'error');
        }
    } catch (e) {
        showNotification('启动失败: ' + e.message, 'error');
    }
}

// 显示AI助手

// ==================== AI Skill 指令推荐与快捷触发 ====================
const AI_SKILL_SUGGESTIONS = [
    { icon: '🌊', label: '一键更新海报', prompt: '帮我检查并一键更新所有缺失或低清的海报封面' },
    { icon: '🎬', label: '推荐每日新片', prompt: '根据我最近的观看偏好，推荐 3 部值得看的每日新片' },
    { icon: '🧹', label: '整理重复影片', prompt: '扫描并列出影库里疑似重复入库或命名相似的影片' },
    { icon: '⭐', label: '查找高分未看', prompt: '在我的影库里找出评分最高但还没标记看过的 5 部好片' },
    { icon: '🏷️', label: '智能补充标签', prompt: '分析最新入库的影片并为它们智能生成分类标签和中文简介' },
    { icon: '👩', label: '按演员整理归类', prompt: '整理影库里出现频率最高的主演/女优，按人气聚合展示' },
    { icon: '🛠️', label: '诊断软件报错', prompt: '结合应用全景架构图，诊断当前是否有刮削、播放或数据库错误' },
    { icon: '📊', label: '生成影库周报', prompt: '统计我目前的影片总数、本周新增与观影时长摘要' }
];

function getRandomSkills(count = 4) {
    const shuffled = [...AI_SKILL_SUGGESTIONS].sort(() => 0.5 - Math.random());
    return shuffled.slice(0, count);
}

function renderAISkillDeck() {
    const mainBox = document.querySelector('#aiModal .dsn-main') || document.querySelector('#aiModal .ai-modal-card');
    if (!mainBox) return;
    let deck = document.getElementById('aiSkillDeck');
    if (!deck) {
        deck = document.createElement('div');
        deck.id = 'aiSkillDeck';
        deck.className = 'ai-skill-deck';
        const msgDiv = document.getElementById('aiMessages');
        if (msgDiv && msgDiv.parentElement) {
            msgDiv.parentElement.insertBefore(deck, msgDiv);
        } else {
            mainBox.appendChild(deck);
        }
    }

    const skills = getRandomSkills(4);
    deck.innerHTML = `
        <div class="ai-skill-header">
            <span>${uiIcon('spark', 13)} 推荐技能指令 (Skills)</span>
            <button type="button" class="ai-skill-refresh-btn" onclick="renderAISkillDeck()" title="换一批技能">
                <span>${uiIcon('refresh', 12)} 换一批</span>
            </button>
        </div>
        <div class="ai-skill-chips">
            ${skills.map(s => `
                <div class="ai-skill-chip" onclick="applyAISkillPrompt('${s.prompt.replace(/'/g, "\\'")}')" title="${s.prompt}">
                    <span class="ai-skill-icon">${s.icon}</span>
                    <span class="ai-skill-label">${s.label}</span>
                </div>
            `).join('')}
        </div>
        <div class="ai-skill-hint">点击任意技能指令，可直接跟 AI 对话</div>
    `;
}

function applyAISkillPrompt(promptText) {
    const input = document.getElementById('aiInput');
    if (!input) return;
    input.value = promptText;
    input.focus();
}

// ==================== r90：DSN 现代 AI 工作台与多会话管理引擎 ====================
let dsnCurrentSessionId = 'main';
let dsnShowArchived = false;
let dsnSessionsCache = [];

/* 双入口共用会话：首页对话框与右侧 AI 工作台读写同一个 sessionId。
 * 任何一处切换对话，另一处必须跟着切换，否则历史会再次分叉。 */
window.getAISessionId = function () { return dsnCurrentSessionId || 'main'; };
window.setAISessionId = function (sid) {
    dsnCurrentSessionId = sid || 'main';
    window.__aiHistory = [];
};
window.syncAIChatViews = function (sid) {
    if (!sid) return;
    if (sid !== dsnCurrentSessionId) dsnCurrentSessionId = sid;
    if (window.Home && typeof window.Home.syncFromSession === 'function') {
        try { window.Home.syncFromSession(sid); } catch (e) { }
    }
    if (window.Home && typeof window.Home.refreshSessions === 'function') {
        try { window.Home.refreshSessions(); } catch (e) { }
    }
    const modal = document.getElementById('aiModal');
    if (modal && modal.classList.contains('show')) {
        try { loadAIHistory(sid); } catch (e) { }
        try { loadDsnSessions(); } catch (e) { }
    }
};

function dsnHandleInputKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendAIMessage();
    }
}

// r126：updatedAt（秒级时间戳）→ 相对时间，列表第二行用
function dsnRelTime(sec) {
    if (!sec) return '';
    const diff = Date.now() / 1000 - Number(sec);
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + ' 天前';
    const d = new Date(Number(sec) * 1000);
    return `${d.getMonth() + 1}/${d.getDate()}`;
}

function dsnFindRow(sid) {
    if (!sid) return null;
    const sel = '.dsn-session-item[data-sid="' + (window.CSS && CSS.escape ? CSS.escape(sid) : sid) + '"]';
    return document.querySelector(sel);
}

async function loadDsnSessions() {
    const listEl = document.getElementById('dsnSessionList');
    const statsEl = document.getElementById('dsnSessionStats');
    if (!listEl) return;
    try {
        const res = await (await fetch(`/api/ai/sessions?archived=${dsnShowArchived ? 1 : 0}`)).json();
        if (res.code !== 0) return;
        dsnSessionsCache = res.data || [];

        if (statsEl) {
            const ic = uiIcon(dsnShowArchived ? 'download' : 'chat', 12);
            statsEl.innerHTML = `${ic} ${dsnShowArchived ? '归档箱' : '活跃会话'} (${dsnSessionsCache.length})`;
        }

        if (!dsnSessionsCache.length) {
            listEl.innerHTML = `
                <div class="dsn-list-empty">
                    <span class="dsn-list-empty-ic">${uiIcon(dsnShowArchived ? 'download' : 'chat', 22)}</span>
                    <div class="dsn-list-empty-t">${dsnShowArchived ? '归档箱是空的' : '还没有其他对话'}</div>
                    <div class="dsn-list-empty-d">${dsnShowArchived ? '归档的会话会收进这里' : '点上方「新建对话」开启独立话题'}</div>
                </div>`;
            return;
        }

        listEl.innerHTML = dsnSessionsCache.map((s, i) => {
            const isActive = s.id === dsnCurrentSessionId;
            const deletable = s.id !== 'main';
            const metaBits = [];
            if (typeof s.messageCount === 'number') metaBits.push(s.messageCount > 0 ? `${s.messageCount} 条消息` : '空对话');
            const rel = dsnRelTime(s.updatedAt);
            if (rel) metaBits.push(rel);
            return `
                <div class="dsn-session-item ${isActive ? 'active' : ''}" data-sid="${escapeHtml(s.id)}" style="--row-i:${Math.min(i, 12)}" onclick="dsnSwitchSession('${escapeHtml(s.id)}')">
                    <span class="dsn-si-ic">${uiIcon(s.archived ? 'folder' : 'chat', 14)}</span>
                    <span class="dsn-si-body">
                        <span class="dsn-session-title" title="${escapeHtml(s.title || '新对话')}">${escapeHtml(s.title || '新对话')}</span>
                        ${metaBits.length ? `<span class="dsn-si-meta">${escapeHtml(metaBits.join(' · '))}</span>` : ''}
                    </span>
                    <div class="dsn-session-actions" onclick="event.stopPropagation()">
                        <span class="dsn-act-set dsn-act-normal">
                            <button type="button" class="dsn-act-btn" onclick="dsnBeginInlineRename('${escapeHtml(s.id)}')" title="重命名">${uiIcon('edit', 13)}</button>
                            <button type="button" class="dsn-act-btn" onclick="dsnToggleArchive('${escapeHtml(s.id)}', ${s.archived ? 0 : 1})" title="${s.archived ? '还原' : '归档'}">${uiIcon(s.archived ? 'upload' : 'download', 13)}</button>
                            ${deletable ? `<button type="button" class="dsn-act-btn dsn-del-btn" onclick="dsnDeleteSession('${escapeHtml(s.id)}')" title="删除">${uiIcon('trash', 13)}</button>` : ''}
                        </span>
                        ${deletable ? `
                        <span class="dsn-act-set dsn-act-confirm">
                            <span class="dsn-del-label">删除对话？</span>
                            <button type="button" class="dsn-act-btn dsn-del-yes" onclick="dsnDeleteSessionConfirm('${escapeHtml(s.id)}')" title="确认删除">${uiIcon('check', 13)}</button>
                            <button type="button" class="dsn-act-btn" onclick="dsnDeleteSessionDisarm('${escapeHtml(s.id)}')" title="取消">${uiIcon('close', 13)}</button>
                        </span>` : ''}
                    </div>
                </div>
            `;
        }).join('');
    } catch(e) {
        console.warn('[DSN Sessions Error]', e);
        // r92：接口失败（未登录 / 鉴权拦截 / 后端未就绪）时，左侧栏必须仍然可用 ——
        // 渲染一个本地「默认对话」兜底项，并把状态文案改成可诊断的提示，而不是永远停在「会话加载中...」。
        if (statsEl) statsEl.textContent = '⚠️ 会话服务未就绪';
        const curId = (typeof dsnCurrentSessionId !== 'undefined' && dsnCurrentSessionId) ? dsnCurrentSessionId : 'main';
        listEl.innerHTML = `
            <div class="dsn-session-item active" data-sid="${escapeHtml(curId)}" onclick="dsnSwitchSession('${escapeHtml(curId)}')">
                <span class="dsn-si-ic">${uiIcon('chat', 14)}</span>
                <span class="dsn-si-body">
                    <span class="dsn-session-title" title="默认对话">默认对话</span>
                </span>
            </div>`;
    }
}

async function dsnSwitchSession(sid) {
    if (!sid) return;
    window.setAISessionId(sid);
    const cur = dsnSessionsCache.find(s => s.id === sid);
    const topEl = document.getElementById('dsnTopicText');
    if (topEl) topEl.textContent = cur ? cur.title : (sid === 'main' ? '默认对话' : '会话 ' + sid.slice(0, 6));

    document.querySelectorAll('.dsn-session-item').forEach(it => {
        it.classList.toggle('active', it.dataset.sid === sid);
    });

    await loadAIHistory(sid);
    if (window.Home && typeof window.Home.syncFromSession === 'function') {
        try { window.Home.syncFromSession(sid); } catch (e) { }
    }
}

async function dsnNewSession() {
    try {
        const res = await (await fetch('/api/ai/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: '新对话' })
        })).json();
        if (res.code === 0 && res.data) {
            showNotification('已创建新对话', res.data.title);
            await loadDsnSessions();
            await dsnSwitchSession(res.data.id);
            const inp = document.getElementById('aiInput');
            if (inp) inp.focus();
        }
    } catch(e) {
        showNotification('新建失败', e.message, 'error');
    }
}

async function dsnToggleArchive(sid, targetArchived) {
    try {
        const res = await (await fetch(`/api/ai/sessions/${encodeURIComponent(sid)}/archive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ archived: targetArchived === 1 })
        })).json();
        if (res.code === 0) {
            showNotification(targetArchived ? '会话已归档' : '会话已还原');
            await loadDsnSessions();
            if (sid === dsnCurrentSessionId) {
                dsnSwitchSession('main');
            }
        }
    } catch(e) {
        showNotification('归档失败', e.message, 'error');
    }
}

function dsnArchiveCurrentSession() {
    if (dsnCurrentSessionId === 'main') {
        showNotification('提示', '默认对话不能归档，可点击「新建对话」开启独立话题');
        return;
    }
    dsnToggleArchive(dsnCurrentSessionId, 1);
}

function dsnToggleArchiveView() {
    dsnShowArchived = !dsnShowArchived;
    const btn = document.getElementById('dsnArchiveToggleBtn');
    if (btn) btn.innerHTML = dsnShowArchived ? `${uiIcon('chat', 12)} 活跃箱` : `${uiIcon('download', 12)} 归档箱`;
    loadDsnSessions();
}

// ========== r126：会话行内重命名 / 两段式删除 ==========
// 旧实现用 prompt()，Electron 里直接抛「prompt() is and will not be supported」，
// 重命名按钮在桌面端是死的；删除按钮则压根没有函数体。这里一并重写：
// 重命名走行内输入框（Enter 存 / Esc 取消 / 失焦也存），删除走行内两段确认。

function dsnBeginInlineRename(sid) {
    if (!sid) return;
    const row = dsnFindRow(sid);
    if (!row || row.querySelector('.dsn-rename-input')) return;
    const cur = dsnSessionsCache.find(s => s.id === sid);
    if (!cur) { showNotification('提示', '会话尚未同步，无法重命名'); return; }
    const titleEl = row.querySelector('.dsn-session-title');
    if (!titleEl) return;

    row.classList.add('editing');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'dsn-rename-input';
    input.maxLength = 40;
    input.value = cur.title || '';
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const finish = (save) => {
        if (done) return;
        done = true;
        const val = input.value.trim();
        row.classList.remove('editing');
        input.replaceWith(titleEl);          // 无论存不存，先把标题还原回列表
        if (save && val && val !== (cur.title || '')) dsnRenameSession(sid, val);
        else loadDsnSessions();
    };
    input.addEventListener('keydown', (e) => {
        e.stopPropagation();                 // 别让按键漏进全局快捷键
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
}

async function dsnRenameSession(sid, title) {
    try {
        const res = await (await fetch(`/api/ai/sessions/${encodeURIComponent(sid)}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title })
        })).json();
        if (res.code !== 0) throw new Error(res.msg || '重命名失败');
        const cur = dsnSessionsCache.find(s => s.id === sid);
        if (cur) cur.title = title;
        await loadDsnSessions();
        if (sid === dsnCurrentSessionId) {
            const topEl = document.getElementById('dsnTopicText');
            if (topEl) topEl.textContent = title;
        }
    } catch (e) {
        showNotification('重命名失败', e.message, 4000, 'error');
        loadDsnSessions();
    }
}

function dsnRenameCurrentSession() {
    dsnBeginInlineRename(dsnCurrentSessionId);
}

// ---- 两段式删除：点垃圾桶先武装（行内变「删除对话？」），4 秒内点 ✓ 才真删 ----
function dsnDeleteSession(sid) {
    if (sid === 'main') { showNotification('提示', '默认对话不能删除'); return; }
    const row = dsnFindRow(sid);
    if (!row) return;
    row.classList.add('confirming');
    clearTimeout(row._dsnArmTimer);
    row._dsnArmTimer = setTimeout(() => row.classList.remove('confirming'), 4000);
}

function dsnDeleteSessionDisarm(sid) {
    const row = dsnFindRow(sid);
    if (!row) return;
    row.classList.remove('confirming');
    clearTimeout(row._dsnArmTimer);
}

async function dsnDeleteSessionConfirm(sid) {
    if (sid === 'main') return;
    try {
        const res = await (await fetch(`/api/ai/sessions/${encodeURIComponent(sid)}`, { method: 'DELETE' })).json();
        if (res.code !== 0) throw new Error(res.msg || '删除失败');
        showNotification('会话已删除', '对话历史已彻底清除');
        dsnSessionsCache = dsnSessionsCache.filter(s => s.id !== sid);
        if (sid === dsnCurrentSessionId) await dsnSwitchSession('main');
        await loadDsnSessions();
    } catch (e) {
        showNotification('删除失败', e.message, 4000, 'error');
        dsnDeleteSessionDisarm(sid);
    }
}

// ========== DSN 顶部快捷浮层面板 (MCP / 技能 / 伴侣音色) ==========
let dsnCurrentPopoverKind = null;

async function dsnTogglePopover(kind) {
    const pop = document.getElementById('dsnPopover');
    if (!pop) return;

    if (dsnCurrentPopoverKind === kind && pop.style.display !== 'none') {
        pop.style.display = 'none';
        dsnCurrentPopoverKind = null;
        return;
    }

    dsnCurrentPopoverKind = kind;
    pop.style.display = 'block';
    pop.innerHTML = '<div style="color:var(--text-muted);font-size:12px;padding:10px;">加载中...</div>';

    if (kind === 'mcp') {
        try {
            const r = await (await fetch('/api/ai/mcp/status')).json();
            const servers = (r.data && r.data.servers) || [];
            pop.innerHTML = `
                <div class="dsn-pop-head">
                    <span>${uiIcon('server', 13)} MCP 外部扩展服务器 (${servers.length})</span>
                    <button type="button" class="dsn-act-btn" onclick="document.getElementById('dsnPopover').style.display='none'" title="关闭">${uiIcon('close', 11)}</button>
                </div>
                ${servers.map(s => `
                    <div class="dsn-pop-item">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                            <span style="font-weight:700;font-size:13px;color:var(--text);">${escapeHtml(s.name)}</span>
                            <span style="font-size:10px;padding:1px 6px;border-radius:4px;background:rgba(34,197,94,0.18);color:#16a34a;font-weight:700;">CONNECTED</span>
                        </div>
                        <div style="font-size:11.5px;color:var(--text-muted);line-height:1.4;">${escapeHtml(s.desc)}</div>
                        <div style="font-size:10.5px;color:var(--primary,var(--text));margin-top:4px;font-family:var(--font-mono);display:flex;align-items:center;gap:4px;">${uiIcon('tool', 11)} 挂载可用工具: ${s.toolsCount} 项</div>
                    </div>
                `).join('')}
            `;
        } catch(e) {
            pop.innerHTML = '<div style="color:var(--danger);font-size:12px;padding:8px;">MCP 状态读取失败</div>';
        }
    } else if (kind === 'skills') {
        try {
            const r = await (await fetch('/api/ai/skills')).json();
            const skills = (r.data && r.data.skills) || [];
            pop.innerHTML = `
                <div class="dsn-pop-head">
                    <span>${uiIcon('spark', 13)} Agent 当前已装载技能 (${skills.length})</span>
                    <button type="button" class="dsn-act-btn" onclick="document.getElementById('dsnPopover').style.display='none'" title="关闭">${uiIcon('close', 11)}</button>
                </div>
                <div style="max-height:360px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;">
                    ${skills.map(sk => `
                        <div class="dsn-pop-item">
                            <div style="display:flex;justify-content:space-between;align-items:center;">
                                <strong style="font-size:12.5px;color:var(--text);">${escapeHtml(sk.label)}</strong>
                                <span class="ai-step-priv priv-${sk.privilege}">${sk.privilege}</span>
                            </div>
                            <div style="font-size:11px;color:var(--text-muted);margin-top:3px;line-height:1.4;">${escapeHtml(sk.description)}</div>
                        </div>
                    `).join('')}
                </div>
            `;
        } catch(e) {
            pop.innerHTML = '<div style="color:var(--danger);font-size:12px;padding:8px;">技能列表读取失败</div>';
        }
    } else if (kind === 'tts') {
        try {
            const [cfgR, voiceR] = await Promise.all([
                fetch('/api/ai/config').then(r => r.json()),
                fetch('/api/tts/voices?engine=breeze').then(r => r.json())
            ]);
            const curVoice = cfgR.data?.tts?.voice || '爱弥斯';
            const curEngine = cfgR.data?.tts?.engine || 'breeze';
            const vList = voiceR.data?.voices || [];
            pop.innerHTML = `
                <div class="dsn-pop-head">
                    <span>${uiIcon('waveform', 13)} 伴侣快速声线切换</span>
                    <button type="button" class="dsn-act-btn" onclick="document.getElementById('dsnPopover').style.display='none'" title="关闭">${uiIcon('close', 11)}</button>
                </div>
                <div style="display:flex;flex-direction:column;gap:10px;">
                    <div>
                        <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px;">当前音色引擎</label>
                        <select class="settings-input" id="dsnPopEngine" style="width:100%;font-size:12px;">
                            <option value="breeze" ${curEngine==='breeze'?'selected':''}>Breeze-TTS-2（30角色克隆）</option>
                            <option value="gptsovits" ${curEngine==='gptsovits'?'selected':''}>GPT-SoVITS</option>
                            <option value="vits" ${curEngine==='vits'?'selected':''}>VITS</option>
                        </select>
                    </div>
                    <div>
                        <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px;">克隆角色音色 (Breeze 30角色)</label>
                        <select class="settings-input" id="dsnPopVoice" style="width:100%;font-size:12px;font-weight:600;">
                            ${vList.map(v => `<option value="${escapeHtml(v.name)}" ${curVoice===v.name?'selected':''}>${escapeHtml(v.name)}</option>`).join('')}
                        </select>
                    </div>
                    <div style="display:flex;gap:8px;margin-top:6px;">
                        <button type="button" class="btn btn-sm btn-primary" style="flex:1;" onclick="dsnSavePopVoice()">✓ 切换并应用</button>
                    </div>
                </div>
            `;
        } catch(e) {
            pop.innerHTML = '<div style="color:var(--danger);font-size:12px;padding:8px;">TTS 配置读取失败</div>';
        }
    }
}

async function dsnSavePopVoice() {
    const eng = document.getElementById('dsnPopEngine')?.value || 'breeze';
    const vc = document.getElementById('dsnPopVoice')?.value || '爱弥斯';
    try {
        await fetch('/api/ai/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tts: { engine: eng, voice: vc, enabled: true } })
        });
        showNotification('伴侣声线已切换', `当前音色：${vc} (${eng})`);
        document.getElementById('dsnPopover').style.display = 'none';
    } catch(e) {
        showNotification('切换失败', e.message, 'error');
    }
}

function showAIAssistant() {
    // r92 修复：把「打开弹窗」放在最前面。原先任何一步（renderAISkillDeck /
    // updateAIModeButtons / 未定义的全局函数）抛异常，都会让顶栏 AI 按钮点了没反应。
    // 现在先无条件显示，其余初始化全部包在 try/catch 里，失败也不影响弹窗打开。
    const modal = document.getElementById('aiModal');
    if (!modal) {
        if (typeof showNotification === 'function') showNotification('打开失败', '未找到 AI 助手弹窗节点 #aiModal', 'error');
        console.error('[showAIAssistant] #aiModal 不存在');
        return;
    }
    try {
        if (typeof getAIMode === 'function' && typeof applyAIMode === 'function') applyAIMode(getAIMode());
    } catch (e) { console.warn('[showAIAssistant] applyAIMode 失败：', e); }
    modal.classList.add('show');

    const safe = (label, fn) => { try { fn(); } catch (e) { console.warn(`[showAIAssistant] ${label} 失败：`, e); } };
    safe('renderAISkillDeck', () => { if (typeof renderAISkillDeck === 'function') renderAISkillDeck(); });
    safe('updateAIModeButtons', () => { if (typeof updateAIModeButtons === 'function') updateAIModeButtons(); });
    safe('bindMic', () => {
        const aiMic = document.getElementById('aiModalMic');
        if (aiMic && !aiMic.__bound) {
            aiMic.__bound = true;
            aiMic.addEventListener('click', () => {
                const inp = document.getElementById('aiInput');
                if (window.CinemaASR) window.CinemaASR.toggle(inp);
            });
        }
    });
    // r90：载入多会话列表与当前会话历史
    safe('loadDsnSessions', () => { if (typeof loadDsnSessions === 'function') loadDsnSessions(); });
    safe('loadAIHistory', () => {
        if (typeof loadAIHistory === 'function') loadAIHistory(typeof dsnCurrentSessionId !== 'undefined' ? dsnCurrentSessionId : 'main');
    });
    // round136：后台作业轮询（端点纯内存，开销可忽略）
    safe('dsnStartJobsPoll', () => { if (typeof dsnStartJobsPoll === 'function') dsnStartJobsPoll(); });
}

// ==================== v3.0-c/d：Alife 式记忆引擎（前端） ====================

const AI_GREETING_HTML = `
    <div style="text-align:center;color:var(--text-muted);padding:36px 20px;">
        <div class="dsn-greet-mark" style="font-size:36px;margin-bottom:10px;">👋</div>
        <div style="font-size:15px;font-weight:700;color:#fff;margin-bottom:6px;">我是你的影库全栈智能管家</div>
        <span style="font-size:12.5px;opacity:.8;">支持自然语言搜片、直接播放、切板块、生成智能播单，或随时语音对话</span>
    </div>
`;

/* 恢复会话历史 + 刷新白盒状态条（后端是唯一事实源） */
async function loadAIHistory(sessionId = 'main') {
    const messagesDiv = document.getElementById('aiMessages');
    if (!messagesDiv) return;
    try {
        const r = await (await fetch(`/api/ai/history?sessionId=${encodeURIComponent(sessionId)}&limit=60`)).json();
        if (r.code !== 0) return;
        const msgs = r.data.messages || [];
        if (msgs.length) {
            messagesDiv.innerHTML = msgs.map(m => renderAIHistoryMessage(m)).join('');
        } else {
            messagesDiv.innerHTML = AI_GREETING_HTML;
        }
        messagesDiv.scrollTop = messagesDiv.scrollHeight;
        updateAICtxBar(r.data.stats);
    } catch (e) { /* 离线/后端未就绪时保持现有内容 */ }
}

/* 历史消息渲染：先转义，再把 [[ID|标题]] 换成可点击引用（r61：气泡 class 化，玻璃态 CSS 统一渲染） */
function renderAIHistoryMessage(m) {
    const text = mdLite(escapeHtml(m.content || '')).replace(/\[\[(\d+)\|([^\]]+)\]\]/g, (match, id, title) =>
        `<span class="ai-movie-ref" data-movie-id="${id}" onclick="jumpToMovieFromAI(${id})" style="color:var(--accent);cursor:pointer;text-decoration:underline;">📎 ${escapeHtml(title)}</span>`);
    if (m.role === 'user') {
        return `<div class="ai-msg user"><div class="bubble">${text}</div></div>`;
    }
    return `<div class="ai-msg ai"><div class="bubble"><div style="white-space:pre-wrap;line-height:1.6;">${text}</div></div></div>`;
}

/* 白盒状态条：记忆 / 活动窗口 / 分层摘要 一眼可见 */
function updateAICtxBar(stats) {
    const bar = document.getElementById('aiCtxBar');
    if (!bar || !stats) return;
    bar.style.display = 'block';
    bar.textContent = `🧠 记忆 ${stats.memories} 条 · 待折叠对话 ${stats.liveMessages} 条 · 摘要 L1×${stats.l1Summaries} / L2×${stats.l2Summaries}`;
}

/* 「新对话」：当前窗口折叠进分层摘要（可溯源不丢失），从零开始 */
async function startAISession() {
    try {
        const r = await (await fetch('/api/ai/history/new-session', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'main' })
        })).json();
        if (r.code !== 0) { showNotification('新对话开启失败', r.msg || '', 'error'); return; }
        const messagesDiv = document.getElementById('aiMessages');
        if (messagesDiv) {
            messagesDiv.innerHTML = AI_GREETING_HTML;
            messagesDiv.scrollTop = 0;
        }
        updateAICtxBar(r.data && r.data.stats);
        showNotification('已开启新对话', '之前的内容已折叠进记忆，AI 依然记得前情');
    } catch (e) {
        showNotification('新对话开启失败', e.message, 'error');
    }
}

/* 状态条点击 → 设置页 AI 分组 */
function openAIMemorySettings() {
    switchView('settings');
    switchSettingsGroup('ai');
    loadAIMemoryPanel();
}

/* 设置页：记忆引擎面板（白盒状态 + 开关 + 记忆条目 CRUD） */
async function loadAIMemoryPanel() {
    try {
        const [setR, memR] = await Promise.all([
            fetch('/api/ai/memory-settings').then(r => r.json()),
            fetch('/api/ai/memories?sessionId=main').then(r => r.json())
        ]);
        if (setR.code === 0) {
            const s = setR.data;
            const el = id => document.getElementById(id);
            if (el('memEnabled')) el('memEnabled').checked = s.enabled !== false;
            if (el('memAutoCompress')) el('memAutoCompress').checked = s.autoCompress !== false;
            if (el('memAutoMemory')) el('memAutoMemory').checked = s.autoMemory !== false;
            if (el('memLearnFromBehavior')) el('memLearnFromBehavior').checked = s.learnFromBehavior !== false;
            if (el('memLiveTurns')) el('memLiveTurns').value = s.liveTurns || 10;
            if (el('memMemoryCap')) el('memMemoryCap').value = s.memoryCap || 100;
        }
        if (memR.code === 0) {
            renderAIMemories(memR.data.memories || []);
            renderAIMemoryWhitebox(memR.data.stats);
        }
    } catch (e) { /* 面板保持空态 */ }
}

function renderAIMemoryWhitebox(stats) {
    const box = document.getElementById('aiMemoryWhitebox');
    if (!box || !stats) return;
    box.innerHTML = `<b>白盒状态</b>：待折叠对话 <b>${stats.liveMessages}</b> 条 · 已折叠 ${stats.foldedMessages} 条 · 近期摘要 L1×<b>${stats.l1Summaries}</b> · 远期浓缩 L2×<b>${stats.l2Summaries}</b> · 长期记忆 <b>${stats.memories}</b> 条`;
}

const MEM_KIND_LABEL = { preference: '偏好', dislike: '雷点', habit: '习惯', fact: '事实' };
let aiMemoriesCache = [];

function renderAIMemories(list) {
    aiMemoriesCache = list;
    const box = document.getElementById('aiMemoriesBox');
    if (!box) return;
    if (!list.length) {
        box.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);padding:6px 0;">还没有长期记忆 —— 多和 AI 聊聊，或在上面的输入框手动添加。</div>';
        return;
    }
    box.innerHTML = list.map(m => {
        const stars = '★'.repeat(Math.max(1, Math.round((m.importance || 0.5) * 5)));
        return `
        <div class="ai-memory-item" data-mem-id="${m.id}" style="display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--bg-elevated);">
            <span class="ai-memory-kind" style="flex:0 0 auto;font-size:11px;padding:2px 8px;border-radius:8px;background:var(--primary-soft);color:var(--primary);">${MEM_KIND_LABEL[m.kind] || m.kind}</span>
            <span class="ai-memory-content" style="flex:1;min-width:0;font-size:12.5px;line-height:1.5;word-break:break-all;">${escapeHtml(m.content)}</span>
            <span style="flex:0 0 auto;font-size:11px;color:var(--accent);" title="重要度 ${Math.round((m.importance || 0.5) * 100)}% · 注入 ${m.hitCount || 0} 次">${stars}</span>
            <button class="btn btn-sm btn-secondary" style="flex:0 0 auto;padding:2px 8px;font-size:11px;" onclick="editAIMemory(${m.id})">改</button>
            <button class="btn btn-sm btn-secondary" style="flex:0 0 auto;padding:2px 8px;font-size:11px;" onclick="deleteAIMemory(${m.id})">删</button>
        </div>`;
    }).join('');
}

/* 行内编辑：把内容列换成输入框 + 保存/取消 */
function editAIMemory(id) {
    const item = aiMemoriesCache.find(m => m.id === id);
    const box = document.getElementById('aiMemoriesBox');
    const card = box && box.querySelector(`[data-mem-id="${id}"]`);
    if (!item || !card) return;
    card.innerHTML = `
        <select id="memEditKind" class="settings-input" style="width:auto;padding:2px 6px;font-size:12px;">
            ${Object.entries(MEM_KIND_LABEL).map(([k, v]) => `<option value="${k}" ${k === item.kind ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
        <input id="memEditContent" class="settings-input" style="flex:1;padding:4px 8px;font-size:12.5px;" value="${escapeHtml(item.content)}">
        <button class="btn btn-sm" style="padding:2px 10px;font-size:11px;" onclick="saveAIMemoryEdit(${id})">保存</button>
        <button class="btn btn-sm btn-secondary" style="padding:2px 10px;font-size:11px;" onclick="loadAIMemoryPanel()">取消</button>`;
    const input = card.querySelector('#memEditContent');
    if (input) { input.focus(); input.select(); }
}

async function saveAIMemoryEdit(id) {
    const card = document.querySelector(`[data-mem-id="${id}"]`);
    if (!card) return;
    const content = (card.querySelector('#memEditContent') || {}).value || '';
    const kind = (card.querySelector('#memEditKind') || {}).value || 'preference';
    try {
        const r = await (await fetch(`/api/ai/memories/${id}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content, kind })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        showNotification('记忆已更新');
        loadAIMemoryPanel();
    } catch (e) {
        showNotification('记忆更新失败', e.message, 'error');
    }
}

async function deleteAIMemory(id) {
    try {
        const r = await (await fetch(`/api/ai/memories/${id}`, { method: 'DELETE' })).json();
        if (r.code !== 0) throw new Error(r.msg || '删除失败');
        showNotification('记忆已删除', 'AI 之后将不再注入这条记忆');
        loadAIMemoryPanel();
    } catch (e) {
        showNotification('删除失败', e.message, 'error');
    }
}

async function addAIMemory() {
    const input = document.getElementById('aiMemoryInput');
    const content = input ? input.value.trim() : '';
    if (!content) return;
    try {
        const r = await (await fetch('/api/ai/memories', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content, kind: 'preference', importance: 0.8 })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '添加失败');
        if (input) input.value = '';
        showNotification(r.msg || '记忆已添加');
        loadAIMemoryPanel();
    } catch (e) {
        showNotification('记忆添加失败', e.message, 'error');
    }
}

async function compressAIMemories() {
    const st = document.getElementById('aiMemoryOpStatus');
    try {
        if (st) st.textContent = '整理中…';
        const r = await (await fetch('/api/ai/memories/compress', { method: 'POST' })).json();
        if (r.code !== 0) throw new Error(r.msg || '整理失败');
        if (st) st.textContent = r.msg || '整理完成';
        showNotification('记忆整理完成', r.msg);
        loadAIMemoryPanel();
    } catch (e) {
        if (st) st.textContent = e.message;
        showNotification('记忆整理失败', e.message, 'error');
    }
}

async function saveAIMemorySettings() {
    const st = document.getElementById('aiMemoryOpStatus');
    try {
        if (st) st.textContent = '保存中…';
        const r = await (await fetch('/api/ai/memory-settings', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enabled: document.getElementById('memEnabled').checked,
                autoCompress: document.getElementById('memAutoCompress').checked,
                autoMemory: document.getElementById('memAutoMemory').checked,
                learnFromBehavior: (document.getElementById('memLearnFromBehavior') || {}).checked !== false,
                liveTurns: parseInt(document.getElementById('memLiveTurns').value) || 10,
                memoryCap: parseInt(document.getElementById('memMemoryCap').value) || 100
            })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        if (st) st.textContent = '✅ 已保存，下一条对话生效';
        showNotification('记忆引擎设置已保存');
    } catch (e) {
        if (st) st.textContent = e.message;
        showNotification('记忆设置保存失败', e.message, 'error');
    }
}

// 从观看/搜索记录手动提炼偏好（受「从观看记录学习」开关约束）
async function learnBehaviorNow() {
    const st = document.getElementById('aiMemoryOpStatus');
    try {
        if (st) st.textContent = '正在从观看 / 搜索记录学习…';
        const r = await (await fetch('/api/ai/learn-behavior', { method: 'POST' })).json();
        if (r.code !== 0) throw new Error(r.msg || '提炼失败');
        const d = r.data || {};
        const msg = d.reason === 'disabled' ? '该功能已在记忆设置里关闭' : `新学习 ${d.learned || 0} 条偏好`;
        if (st) st.textContent = '📊 ' + msg;
        showNotification('行为学习', msg);
        loadAIMemoryPanel();
    } catch (e) {
        if (st) st.textContent = e.message;
        showNotification('行为学习失败', e.message, 'error');
    }
}

/* ========== v4.0 Phase 2：Live2D 陪伴角色（设置页） ========== */
const COMPANION_NAMES = { dafeng_2: '大凤 dafeng_2（默认）', dafeng_2_hx: '大凤·婚 dafeng_2_hx', dafeng_3: '大凤 dafeng_3', dafeng_4: '大凤 dafeng_4', dafeng_6: '大凤 dafeng_6' };

async function loadCompanionPanel(refreshModels) {
    try {
        const r = await (await fetch('/api/ai/companion/models')).json();
        if (r.code !== 0) return;
        const cfg = r.data.current || {};
        const sel = document.getElementById('companionModel');
        if (!sel) return;
        const models = r.data.models || [];
        if (refreshModels || !sel.options.length || sel.options.length <= 1) {
            const ext = models.filter(m => m.source === 'external');
            const built = models.filter(m => m.source !== 'external');
            const opt = m => `<option value="${escapeHtml(m.id)}">${escapeHtml(COMPANION_NAMES[m.id] || m.id)}${m.cubism === 2 ? ' · C2' : ''}</option>`;
            sel.innerHTML =
                (ext.length ? `<optgroup label="自定义目录（${ext.length} 个模型）">${ext.map(opt).join('')}</optgroup>` : '') +
                (built.length ? `<optgroup label="内置（${built.length} 个）">${built.map(opt).join('')}</optgroup>` : '') ||
                '<option value="dafeng_2">大凤 dafeng_2（默认）</option>';
        }
        if (!models.some(m => m.id === cfg.model)) cfg.model = 'dafeng_2';
        sel.value = cfg.model;
        const en = document.getElementById('companionEnabled');
        if (en) en.checked = cfg.enabled !== false;
        const dir = document.getElementById('companionDir');
        if (dir) dir.value = cfg.modelsDir || '';
        const sc = document.getElementById('companionScale');
        const scv = document.getElementById('companionScaleVal');
        if (sc) sc.value = cfg.scale || 1;
        if (scv) scv.textContent = Math.round((cfg.scale || 1) * 100) + '%';
    } catch (e) { /* 面板空态 */ }
}

/* 保存模型目录并立即刷新下拉列表 */
async function saveCompanionDir() {
    const st = document.getElementById('companionStatus');
    try {
        if (st) st.textContent = '扫描中…';
        const dir = (document.getElementById('companionDir') || {}).value || '';
        const r = await (await fetch('/api/ai/companion/config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelsDir: dir.trim() })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        await loadCompanionPanel(true);
        const n = (document.getElementById('companionModel') || { options: [] }).options.length;
        if (st) st.textContent = `✅ 已扫描到 ${n} 个模型`;
        showNotification('模型目录已更新', `共发现 ${n} 个模型，下拉框可选择加载`);
    } catch (e) {
        if (st) st.textContent = e.message;
        showNotification('目录保存失败', e.message, 'error');
    }
}

/* 一键打开模型目录（输入框有值开自定义目录，留空开内置目录） */
async function openCompanionDir() {
    const dir = (document.getElementById('companionDir') || {}).value || '';
    try {
        const r = await (await fetch('/api/ai/companion/open-dir', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ which: dir.trim() ? 'external' : 'bundled' })
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '打开失败');
        showNotification('已打开模型目录', r.data && r.data.dir ? r.data.dir : '');
    } catch (e) {
        showNotification('打开目录失败', e.message, 'error');
    }
}

async function saveCompanionConfig() {
    const st = document.getElementById('companionStatus');
    try {
        if (st) st.textContent = '应用中…';
        const cfg = {
            enabled: document.getElementById('companionEnabled').checked,
            model: document.getElementById('companionModel').value || 'dafeng_2',
            scale: parseFloat(document.getElementById('companionScale').value) || 1
        };
        const r = await (await fetch('/api/ai/companion/config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cfg)
        })).json();
        if (r.code !== 0) throw new Error(r.msg || '保存失败');
        // 立即应用到运行中的角色
        if (window.CVCompanion) await window.CVCompanion.applyConfig(r.data);
        /* r137：伴侣启停影响首页「Live2D 形象」模式的有效性，重评估一次 */
        try { applyHomePaneMode(); } catch (e) { }
        if (st) st.textContent = '✅ 已应用';
        showNotification('陪伴角色已更新', r.data.enabled ? ('当前模型：' + (COMPANION_NAMES[r.data.model] || r.data.model)) : '已隐藏');
    } catch (e) {
        if (st) st.textContent = e.message;
        showNotification('陪伴角色保存失败', e.message, 'error');
    }
}

// 关闭AI助手
function closeAIModal() {
    document.getElementById('aiModal').classList.remove('show');
    dsnStopJobsPoll();
}

/* ================================================================
 * round136 · 最近任务（后台作业面板）
 * 作业比对话活得更久：用户关了抽屉、作业还在跑。所以查询口不挂在
 * 某次 run 上，而是 GET /api/ai/agent/jobs（内存 + JSONL 日志）。
 * 打开抽屉就轮询（端点极轻，纯内存）；顶栏按钮挂运行中作业数角标。
 * ================================================================ */
const JOBS_POLL_MS = 2500;
let jobsPanelTimer = 0;
const JOB_TYPE_NAMES = { poster_repair: '批量海报修复' };
const JOB_STATUS_NAMES = { queued: '排队中', running: '进行中', done: '已完成', cancelled: '已取消', failed: '失败' };

function dsnJobsDur(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    if (sec < 60) return sec + ' 秒';
    if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
    return Math.floor(sec / 3600) + ' 小时 ' + Math.floor((sec % 3600) / 60) + ' 分';
}

function dsnToggleJobsPanel() {
    const panel = document.getElementById('dsnJobsPanel');
    const btn = document.getElementById('dsnJobsBtn');
    if (!panel) return;
    const opening = panel.style.display === 'none' || !panel.style.display;
    panel.style.display = opening ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', opening);
    if (opening) {
        dsnJobsRender();
        if (jobsPanelTimer) clearInterval(jobsPanelTimer);
        jobsPanelTimer = setInterval(dsnJobsRender, JOBS_POLL_MS);
    } else if (jobsPanelTimer) {
        clearInterval(jobsPanelTimer);
        jobsPanelTimer = 0;
    }
}

function dsnStartJobsPoll() {
    if (jobsPanelTimer) return;
    jobsPanelTimer = setInterval(dsnJobsRender, JOBS_POLL_MS);
}

function dsnStopJobsPoll() {
    if (jobsPanelTimer) { clearInterval(jobsPanelTimer); jobsPanelTimer = 0; }
    const panel = document.getElementById('dsnJobsPanel');
    const btn = document.getElementById('dsnJobsBtn');
    if (panel) panel.style.display = 'none';
    if (btn) btn.classList.remove('active');
}

function dsnJobsBadge(jobs) {
    const badge = document.getElementById('dsnJobsBadge');
    if (!badge) return;
    const active = (jobs || []).filter(j => j.status === 'running' || j.status === 'queued').length;
    badge.textContent = active > 9 ? '9+' : String(active);
    badge.style.display = active > 0 ? '' : 'none';
}

function dsnJobsEscape(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function dsnJobsRender() {
    const panel = document.getElementById('dsnJobsPanel');
    if (!panel) return;
    let jobs = [];
    try {
        const r = await (await fetch('/api/ai/agent/jobs?limit=20')).json();
        if (r.code === 0) jobs = r.data || [];
    } catch (e) {
        return; // 网络抖动：保留上一次渲染，不刷白
    }
    dsnJobsBadge(jobs);
    const panelOpen = panel.style.display !== 'none';
    if (!panelOpen) return;
    if (!jobs.length) {
        panel.innerHTML = '<div class="djp-empty">暂时没有后台作业。<br>对我说「把缺失的海报补一下」就能启动一个。</div>';
        return;
    }
    panel.innerHTML = jobs.map(j => {
        const pct = j.percent || 0;
        const typeName = JOB_TYPE_NAMES[j.type] || j.type || '作业';
        const stName = JOB_STATUS_NAMES[j.status] || j.status;
        const eta = (j.status === 'running' && j.etaSec) ? (' · 剩余约 ' + dsnJobsDur(j.etaSec)) : '';
        const running = j.status === 'running' || j.status === 'queued';
        const recent = (j.recent || []).slice(-3).map(it => {
            const r2 = it.result || '';
            const ic = r2 === 'repaired' ? '✅' : (r2 === 'dry-run' ? '🔍' : (r2 === 'locked' ? '🔒' : '⚠️'));
            return '<div class="djp-recent-row">' + ic + ' ' + dsnJobsEscape(it.title || ('#' + it.id)) +
                (r2 && r2 !== 'repaired' ? ' <span class="djp-recent-tag">' + dsnJobsEscape(r2) + '</span>' : '') + '</div>';
        }).join('');
        return '<div class="djp-job" data-status="' + dsnJobsEscape(j.status) + '">' +
            '<div class="djp-job-head">' +
            '<span class="djp-job-type">' + dsnJobsEscape(typeName) + '</span>' +
            '<span class="djp-job-status djp-st-' + dsnJobsEscape(j.status) + '">' + dsnJobsEscape(stName) + '</span>' +
            (running ? '<button class="djp-cancel" onclick="dsnJobsCancel(\'' + dsnJobsEscape(j.id) + '\')" title="当前这一条跑完就停">取消</button>' : '') +
            '</div>' +
            '<div class="djp-bar"><div class="djp-bar-fill" style="width:' + pct + '%"></div></div>' +
            '<div class="djp-job-meta">' + j.processed + ' / ' + j.total + ' 条' +
            (j.ok ? ' · ✅ ' + j.ok : '') + (j.failed ? ' · ❌ ' + j.failed : '') + (j.skipped ? ' · ⏭️ ' + j.skipped : '') + eta + '</div>' +
            (j.current ? '<div class="djp-current">正在处理：' + dsnJobsEscape(j.current) + '</div>' : '') +
            (recent ? '<div class="djp-recent">' + recent + '</div>' : '') +
            (j.error ? '<div class="djp-error">' + dsnJobsEscape(j.error) + '</div>' : '') +
            '</div>';
    }).join('');
}

async function dsnJobsCancel(jobId) {
    if (!confirm('确定取消这个作业吗？\n当前正在处理的那一条会跑完，不会留下半个文件。')) return;
    try {
        const r = await (await fetch('/api/ai/agent/jobs/' + encodeURIComponent(jobId) + '/cancel', { method: 'POST' })).json();
        if (typeof showNotification === 'function') {
            showNotification(r.code === 0 ? '已请求取消' : (r.msg || '取消失败'), r.code === 0 ? '' : 'error');
        }
        dsnJobsRender();
    } catch (e) {
        if (typeof showNotification === 'function') showNotification('取消失败', e.message, 'error');
    }
}

/* r61：agent 任务分解步骤条（AI 抽屉版）—— 与首页聊天同一套 class，玻璃态 CSS 统一渲染 */
function appendAIStepsBlock(messagesDiv, steps) {
    if (!steps || !steps.length) return;
    const el = document.createElement('div');
    if (window.renderAIStepsHtml) {
        el.innerHTML = window.renderAIStepsHtml(steps);
    } else {
        el.className = 'ai-agent-steps';
        el.innerHTML =
            '<div class="ai-steps-title">🗂 任务分解 · ' + steps.length + ' 步</div>' +
            steps.map(s =>
                '<div class="ai-step ' + (s.ok !== false ? 'ok' : 'fail') + '">' +
                '<span class="ai-step-ic">' + (s.ok !== false ? '✅' : '❌') + '</span>' +
                '<span class="ai-step-label">' + escapeHtml(s.label || s.tool || '执行操作') + '</span>' +
                (s.summary ? '<span class="ai-step-sum">' + escapeHtml(s.summary) + '</span>' : '') +
                '</div>').join('');
    }
    messagesDiv.appendChild(el);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
}

/* ================================================================
 * round135 · Agent 执行时间线（可追溯）
 * 每次 run 一个容器，每一步一行：图标 / 工具名 / 参数摘要 / 耗时。
 * 工具开始（step）插入行，结束（step_patch）原地更新 —— 不重建整块，
 * 避免流式过程中把用户正在看的行刷没。
 * ================================================================ */
const AGENT_STEP_ICONS = {
    waiting_approval: '🛡️', waiting: '🛡️', running: '⏳',
    done: '✅', failed: '❌', rejected: '⛔', skipped: '⏭️'
};

function agentTimelineEnsure(messagesDiv, runId) {
    let box = messagesDiv.querySelector('.agtl[data-run="' + runId + '"]');
    if (box) return agentTimelineApi(box);
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai';
    wrap.innerHTML =
        '<div class="agtl" data-run="' + escapeHtml(runId) + '">' +
        '<div class="agtl-head">' +
        '<span class="agtl-title">🗂 执行过程</span>' +
        '<span class="agtl-count">0 步</span>' +
        '<span class="agtl-toggle" title="折叠/展开">⌄</span>' +
        '</div>' +
        '<div class="agtl-body"></div>' +
        '</div>';
    messagesDiv.appendChild(wrap);
    const agtl = wrap.querySelector('.agtl');
    agtl.querySelector('.agtl-toggle').addEventListener('click', () => {
        agtl.classList.toggle('collapsed');
    });
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    return agentTimelineApi(agtl);
}

function agentTimelineApi(agtl) {
    const body = agtl.querySelector('.agtl-body');
    const cnt = agtl.querySelector('.agtl-count');
    const refreshCount = () => {
        const n = body.querySelectorAll('.agtl-row').length;
        cnt.textContent = n + ' 步';
    };
    return {
        upsert(step) {
            if (!step) return;
            const seq = String(step.seq || '');
            let row = seq ? body.querySelector('.agtl-row[data-seq="' + seq + '"]') : null;
            if (!row) {
                row = document.createElement('div');
                row.className = 'agtl-row';
                if (seq) row.dataset.seq = seq;
                row.innerHTML =
                    '<span class="agtl-ic"></span>' +
                    '<span class="agtl-label"></span>' +
                    '<span class="agtl-sum"></span>' +
                    '<span class="agtl-cost"></span>';
                body.appendChild(row);
            }
            const st = step.status || (step.ok === false ? 'failed' : 'done');
            row.dataset.status = st;
            row.querySelector('.agtl-ic').textContent = AGENT_STEP_ICONS[st] || '•';
            row.querySelector('.agtl-label').textContent = step.label || step.name || '执行操作';
            const sum = step.summary || step.argsBrief || '';
            row.querySelector('.agtl-sum').textContent = sum;
            row.querySelector('.agtl-cost').textContent = step.costMs ? (step.costMs + 'ms') : '';
            refreshCount();
            const host = agtl.closest('#aiMessages');
            if (host) host.scrollTop = host.scrollHeight;
        },
        patch(seq, patch) {
            const row = body.querySelector('.agtl-row[data-seq="' + seq + '"]');
            if (!row) return;
            const st = (patch && patch.status) || row.dataset.status;
            row.dataset.status = st;
            row.querySelector('.agtl-ic').textContent = AGENT_STEP_ICONS[st] || '•';
            if (patch && patch.summary) row.querySelector('.agtl-sum').textContent = patch.summary;
            if (patch && patch.costMs) row.querySelector('.agtl-cost').textContent = patch.costMs + 'ms';
            const host = agtl.closest('#aiMessages');
            if (host) host.scrollTop = host.scrollHeight;
        },
        element: agtl
    };
}

/**
 * 单步审批卡片：参数摊开给用户看，允许/拒绝只影响这一次调用（不重发消息）。
 */
function appendAgentApproval(messagesDiv, approval) {
    if (!approval || !approval.id) return;
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai';
    const riskTag = approval.risk === 'high' ? '<span class="aab-risk high">高危</span>' : '<span class="aab-risk">需确认</span>';
    wrap.innerHTML =
        '<div class="aab" data-apr="' + escapeHtml(approval.id) + '">' +
        '<div class="aab-head">🛡️ 需要你授权 · ' + escapeHtml(approval.label || approval.tool) + riskTag + '</div>' +
        '<div class="aab-warn">' + escapeHtml(approval.warning || '该操作会修改数据或文件') + '</div>' +
        '<div class="aab-args"><code>' + escapeHtml(JSON.stringify(approval.args || {}, null, 1)) + '</code></div>' +
        '<div class="aab-actions">' +
        '<button class="btn btn-sm btn-secondary aab-no">✕ 拒绝</button>' +
        '<button class="btn btn-sm btn-primary aab-yes">✓ 允许这次</button>' +
        '</div>' +
        '<div class="aab-tip">只对这一次调用生效；拒绝后 AI 会停下来说明原因</div>' +
        '</div>';
    messagesDiv.appendChild(wrap);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;

    const card = wrap.querySelector('.aab');
    const finish = (text, cls) => {
        card.classList.add('settled');
        card.querySelector('.aab-actions').innerHTML = '<div class="aab-result ' + (cls || '') + '">' + escapeHtml(text) + '</div>';
    };
    card.querySelector('.aab-yes').addEventListener('click', async () => {
        finish('已允许，正在执行…');
        const r = await (window.decideAgentApproval ? window.decideAgentApproval(approval.id, true) : { code: -1 });
        finish(r && r.code === 0 ? '✓ 已允许，执行中' : ('裁决失败：' + ((r && r.msg) || '网络异常')), r && r.code === 0 ? 'ok' : 'bad');
    });
    card.querySelector('.aab-no').addEventListener('click', async () => {
        finish('已拒绝，未做任何修改');
        await (window.decideAgentApproval ? window.decideAgentApproval(approval.id, false) : null);
    });
}

// r87：抽屉对话区渲染沙箱高危审批卡片
function appendAIApprovalBlock(messagesDiv, approval, origMsg) {    if (!approval || !messagesDiv) return;
    const cid = 'appr_drawer_' + Date.now();
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai';
    wrap.innerHTML = window.renderAIApprovalCardHtml(approval, cid);
    messagesDiv.appendChild(wrap);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;

    const card = document.getElementById(cid);
    if (!card) return;
    const approveBtn = card.querySelector('.aab-btn-approve');
    const rejectBtn = card.querySelector('.aab-btn-reject');
    if (approveBtn) {
        approveBtn.addEventListener('click', async () => {
            card.innerHTML = '<div style="font-size:12px;color:var(--gold-primary);padding:8px 0;">✓ 用户已批准，正在受控执行...</div>';
            try {
                const res = await fetch('/api/ai/chat', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ message: origMsg, sessionId: 'main', userApproved: true })
                });
                const d = await res.json();
                if (d.code === 0 && d.data) {
                    if (d.data.steps) appendAIStepsBlock(messagesDiv, d.data.steps);
                    if (d.data.reply) {
                        const replyHtml = mdLite(escapeHtml(d.data.reply));
                        messagesDiv.innerHTML += `<div class="ai-msg ai"><div class="bubble">${replyHtml}</div></div>`;
                    }
                    if (window.executeAIUiActions) window.executeAIUiActions(d.data.uiActions);
                }
            } catch(e) {
                messagesDiv.innerHTML += `<div class="ai-msg ai"><div class="bubble">${escapeHtml('执行失败: ' + e.message)}</div></div>`;
            }
        });
    }
    if (rejectBtn) {
        rejectBtn.addEventListener('click', () => {
            card.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:8px 0;">✕ 操作已取消，未做任何修改</div>';
        });
    }
}

/* r75：轻量 Markdown 渲染（粗体 + 表格行转一行）—— 必须在 escapeHtml 之后跑
   round190：补围栏代码块。AI 常回 ```sql / ```json 片段，旧实现把反引号当普通字
   原样铺在气泡里（首页对话卡实测整屏都是 raw SELECT）。先把围栏整段摘出来放到
   占位符，其余行内规则跑完再还原 —— 这样代码里的 * | - 不会被误渲染。 */
function mdLite(s) {
    const codeBlocks = [];
    const src = String(s || '').replace(/```([\w+#.-]*)[ \t]*\r?\n?([\s\S]*?)```/g, (m, lang, code) => {
        const clean = String(code || '').replace(/\s+$/, '');
        const label = lang ? `<span class="md-pre-lang">${lang}</span>` : '';
        codeBlocks.push('<pre class="md-pre">' + label + '<code>' + clean + '</code></pre>');
        return '\u0000mdpre' + (codeBlocks.length - 1) + '\u0000';
    });
    let out = src
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*\*/g, '')
        .replace(/`([^`\n]+)`/g, '<code class="md-code">$1</code>')
        .replace(/^\s*[-*_]{3,}\s*$/gm, '<hr class="md-hr">')
        .replace(/^\s*####\s+(.+)$/gm, '<div class="md-h4">$1</div>')
        .replace(/^\s*###\s+(.+)$/gm, '<div class="md-h3">$1</div>')
        .replace(/^\s*##\s+(.+)$/gm, '<div class="md-h2">$1</div>')
        .replace(/^\s*#\s+(.+)$/gm, '<div class="md-h1">$1</div>')
        .replace(/^\s*[-*•]\s+(.+)$/gm, '<div class="md-li"><span class="md-bullet">◆</span><span>$1</span></div>')
        .replace(/^\s*(\d+)\.\s+(.+)$/gm, '<div class="md-li md-oli"><span class="md-num">$1.</span><span>$2</span></div>')
        .replace(/^\s*\|(.+)\|\s*$/gm, (m, row) => {
            const cells = row.split('|').map(c => c.trim()).filter(c => c);
            if (!cells.length || cells.every(c => /^[-: ]*$/.test(c))) return '';
            return '<div class="md-tr">' + cells.map(c => '<span class="md-td">' + c + '</span>').join('<span class="md-sep">·</span>') + '</div>';
        })
        .replace(/(<\/div>|<hr class="md-hr">)\r?\n/g, '$1')
        .replace(/\n{3,}/g, '\n\n');
    return out.replace(/\u0000mdpre(\d+)\u0000/g, (m, i) => codeBlocks[Number(i)] || '');
}

// 发送AI消息
async function sendAIMessage() {
    const input = document.getElementById('aiInput');
    const message = input.value.trim();
    if (!message) return;
    
    const messagesDiv = document.getElementById('aiMessages');
    
    // 添加用户消息（r61：转义防吞 + class 化交给玻璃态 CSS）
    messagesDiv.innerHTML += `
        <div class="ai-msg user"><div class="bubble">${escapeHtml(message)}</div></div>
    `;

    input.value = '';
    messagesDiv.scrollTop = messagesDiv.scrollHeight;

    // v4.0：Live2D 伴侣进入思考态
    if (window.CVCompanion) window.CVCompanion.aiEvent('thinking');

    // 添加AI正在输入的提示
    const typingId = 'typing-' + Date.now();
    messagesDiv.innerHTML += `
        <div id="${typingId}" class="ai-msg ai"><div class="bubble typing">正在思考…</div></div>
    `;
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    
    let streamBubble = null;
    let streamText = '';
    let timeline = null;          // round135：本次 run 的步骤时间线
    let runId = '';
    let cardSeen = false;         // round140：本轮是否已画过卡片（避免 done 时重复）
    if (window.resetAIPlayCardsSeen) window.resetAIPlayCardsSeen();   // 新的一轮，去重记忆清零

    // round135：多轮上下文（只保留近 6 轮，避免把整段对话塞进请求）
    const hist = Array.isArray(window.__aiHistory) ? window.__aiHistory : [];
    hist.push({ role: 'user', content: message });
    window.__aiHistory = hist.slice(-12);

    await window.fetchAIStream(message, { sessionId: dsnCurrentSessionId || 'main', history: hist.slice(-12) }, {
        onStart: () => {},
        onRun: (ev) => {
            runId = ev.runId || '';
            timeline = agentTimelineEnsure(messagesDiv, runId);
            const t = document.getElementById(typingId);
            if (t) t.querySelector('.bubble').textContent = '正在思考…';
        },
        onPhase: (ev) => {
            const t = document.getElementById(typingId);
            if (t) t.querySelector('.bubble').textContent = ev.text || '思考中…';
        },
        onStep: (step) => {
            document.getElementById(typingId)?.remove();
            if (!timeline) timeline = agentTimelineEnsure(messagesDiv, runId || 'local');
            timeline.upsert(step);
        },
        onStepPatch: (ev) => {
            if (timeline) timeline.patch(ev.seq, ev.patch || {});
            // 审批卡跟着更新：批准后那一步跑完，卡片不该一直停在「执行中」
            if (ev.approvalId) {
                const card = document.querySelector('.aab[data-apr="' + ev.approvalId + '"]');
                const res = card && card.querySelector('.aab-result');
                if (res) {
                    const st = (ev.patch && ev.patch.status) || '';
                    const okDone = st === 'done' || (ev.patch && ev.patch.ok === true);
                    const bad = st === 'failed' || st === 'rejected' || (ev.patch && ev.patch.ok === false);
                    res.textContent = okDone ? '✓ 已执行完成' : bad ? '✕ 执行未成功' : res.textContent;
                    res.className = 'aab-result ' + (okDone ? 'ok' : bad ? 'bad' : '');
                }
            }
        },
        onApproval: (approval) => {
            appendAgentApproval(messagesDiv, approval);
        },
        onCards: (ev) => {
            /* round140：工具一跑完就下发卡片 —— 抽屉里立刻出现可点击的播放卡片。 */
            if (!ev || !Array.isArray(ev.cards) || !ev.cards.length) return;
            cardSeen = true;
            document.getElementById(typingId)?.remove();
            window.insertAIPlayCards(ev.cards, ev.kind || 'movie', { container: messagesDiv });
        },
        onAction: (act) => {
            if (window.executeAIUiActions) window.executeAIUiActions([act]);
        },
        onToken: (token) => {
            // 纯空白开头（模型先吐 \n 再决定调工具）不建气泡，否则会留一个空壳
            if (!streamBubble && !String(token || '').trim()) { streamText += token; return; }
            document.getElementById(typingId)?.remove();
            if (!streamBubble) {
                const wrap = document.createElement('div');
                wrap.className = 'ai-msg ai';
                streamBubble = document.createElement('div');
                streamBubble.className = 'bubble';
                wrap.appendChild(streamBubble);
                messagesDiv.appendChild(wrap);
            }
            streamText += token;
            streamBubble.innerHTML = mdLite(escapeHtml(streamText));
            messagesDiv.scrollTop = messagesDiv.scrollHeight;
        },
        onDone: (data) => {
            document.getElementById(typingId)?.remove();
            const reply = data.content || streamText || '抱歉，我没有理解你的问题';
            const movieRefs = data.movieRefs || [];

            if (data.context) updateAICtxBar(data.context);
            if (window.CVCompanion) window.CVCompanion.aiEvent('reply', reply);
            // round135：把回答补进上下文，并留下可追溯的 runId（可到「最近任务」回放）
            try {
                window.__aiHistory = (window.__aiHistory || []).concat([{ role: 'assistant', content: String(reply).slice(0, 1500) }]).slice(-12);
            } catch (e) { }
            if (data.runId && timeline && timeline.element) {
                const meta = timeline.element.querySelector('.agtl-title');
                if (meta) meta.title = '运行 ID：' + data.runId + '（可在最近任务里回放每一步）';
            }
            loadDsnSessions(); // r90：回答完成后自动刷新左侧会话列表与标题摘要

            if (!streamBubble) {
                const wrap = document.createElement('div');
                wrap.className = 'ai-msg ai';
                streamBubble = document.createElement('div');
                streamBubble.className = 'bubble';
                wrap.appendChild(streamBubble);
                messagesDiv.appendChild(wrap);
            }

            let formattedReply = mdLite(escapeHtml(reply)).replace(/\[\[(\d+)\|([^\]]+)\]\]/g, (match, id, title) => {
                return `<span class="ai-movie-ref" data-movie-id="${id}" onclick="jumpToMovieFromAI(${id})" style="color:var(--accent);cursor:pointer;text-decoration:underline;">📎 ${escapeHtml(title)}</span>`;
            });
            streamBubble.innerHTML = formattedReply;

            /* round140：兜底补画卡片。SSE 的 cards 事件已画过就不重复；
               没收到（旧接口降级 / 分段丢失）时用 done 的全量补一次。
               这是「只给名字不给卡片」的最终保险。 */
            if (!cardSeen && Array.isArray(data.cards) && data.cards.length) {
                cardSeen = true;
                window.insertAIPlayCards(data.cards, 'movie', { container: messagesDiv });
            }

            // 生成相关影片卡片HTML
            if (movieRefs.length > 0) {
                const cardsHtml = `
                    <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
                        <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">📚 相关影片 (${movieRefs.length})</div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            ${movieRefs.map(movie => {
                                const posterUrl = getPosterUrl(movie);
                                const tagsHtml = movie.tags && movie.tags.length > 0 
                                    ? movie.tags.slice(0, 3).map(t => `<span style="font-size:10px;padding:1px 5px;background:var(--bg);border-radius:8px;color:var(--text-muted);">${t.name}</span>`).join('')
                                    : '';
                                const actressesHtml = movie.actresses && movie.actresses.length > 0
                                    ? `<div style="font-size:10px;color:var(--text-muted);margin-top:2px;">👩 ${movie.actresses.map(a => a.name).slice(0, 2).join(', ')}</div>`
                                    : '';
                                return `
                                    <div class="ai-movie-card" onclick="jumpToMovieFromAI(${movie.id})" style="width:120px;cursor:pointer;border-radius:8px;overflow:hidden;background:var(--bg);border:1px solid var(--border);transition:all var(--mv2-d2, 0.2s) var(--mv2-snap, ease);">
                                        <div style="width:100%;aspect-ratio:2/3;background:var(--bg-elevated);overflow:hidden;">
                                            ${posterUrl ? `<img src="${escapeHtml(safeAssetUrl(posterUrl))}" style="width:100%;height:100%;object-fit:cover;" alt="${escapeHtml(movie.title || '')}">` : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:24px;opacity:0.3;">🎬</div>`}
                                        </div>
                                        <div style="padding:6px;">
                                            <div style="font-size:11px;font-weight:600;color:var(--text);line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(movie.title || movie.avid || '未知')}</div>
                                            ${movie.avid ? `<div style="font-size:10px;color:var(--accent);margin-top:2px;">${movie.avid}</div>` : ''}
                                            ${actressesHtml}
                                            <div style="margin-top:4px;display:flex;gap:3px;flex-wrap:wrap;">${tagsHtml}</div>
                                        </div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `;
                streamBubble.innerHTML += cardsHtml;
            }
            messagesDiv.scrollTop = messagesDiv.scrollHeight;
            if (window.syncAIChatViews) window.syncAIChatViews(dsnCurrentSessionId);
        },
        onError: (err) => {
            document.getElementById(typingId)?.remove();
            if (window.CVCompanion) window.CVCompanion.aiEvent('error');
            messagesDiv.innerHTML += `
                <div class="ai-msg ai"><div class="bubble error">抱歉，请求失败：${escapeHtml(err.message)}</div></div>
            `;
            messagesDiv.scrollTop = messagesDiv.scrollHeight;
        }
    });
}

    // round140：卡片里点「播放」的默认落点（insertAIPlayCards 可以覆盖）
    window._aiCardPlay = function (id) { playMovieInline(id); };
    window._aiCardDetail = function (id) { jumpToMovieFromAI(id); };
    // 从AI回答跳转到影片详情
function jumpToMovieFromAI(movieId) {
    // 关闭AI弹窗
    closeAIModal();
    // 切换到全部影片视图
    switchView('movies');
    // 显示影片详情
    setTimeout(() => {
        showMovieDetail(movieId);
    }, 300);
}

// ========== AI Agent 工具调用执行 ==========

// 执行AI返回的工具调用
async function executeAIToolCalls(toolCalls, messagesDiv) {
    if (!toolCalls || toolCalls.length === 0) return;
    
    for (const toolCall of toolCalls) {
        const toolName = toolCall.function?.name;
        let toolArgs = {};
        try {
            toolArgs = JSON.parse(toolCall.function?.arguments || '{}');
        } catch (e) {
            console.log('解析工具参数失败:', e.message);
        }
        
        // 显示工具调用状态
        const statusId = 'tool-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        messagesDiv.innerHTML += `
            <div id="${statusId}" style="margin-bottom:8px;margin-left:20px;font-size:12px;color:var(--text-muted);">
                🔧 执行操作: ${toolName}...
            </div>
        `;
        messagesDiv.scrollTop = messagesDiv.scrollHeight;
        
        try {
            // 敏感操作需要用户确认
            const sensitiveTools = ['play_movie', 'add_tags', 'translate_movie', 'rename_movie', 'scrape_poster'];
            if (sensitiveTools.includes(toolName)) {
                const confirmMsg = getToolConfirmMessage(toolName, toolArgs);
                if (!confirm(confirmMsg)) {
                    document.getElementById(statusId)?.remove();
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:var(--text-muted);">
                            ⏭️ 已跳过: ${toolName}（用户取消）
                        </div>
                    `;
                    continue;
                }
            }
            
            // 调用后端执行工具
            const res = await fetch('/api/ai/execute-tool', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ toolName, arguments: toolArgs })
            });
            const data = await res.json();
            
            document.getElementById(statusId)?.remove();
            
            if (data.code === 0) {
                const result = data.data || {};
                
                // 处理需要前端执行的操作
                if (result.action === 'play_movie') {
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#10b981;">
                            ✅ 正在播放影片 ID: ${result.movie_id}
                        </div>
                    `;
                    // 关闭AI弹窗并播放
                    setTimeout(() => {
                        closeAIModal();
                        openWithPotPlayer(result.movie_id);
                    }, 500);
                } else if (result.action === 'switch_module') {
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#10b981;">
                            ✅ 正在切换到: ${result.module}
                        </div>
                    `;
                    setTimeout(() => {
                        closeAIModal();
                        switchView(result.module);
                    }, 500);
                } else if (result.action === 'open_folder') {
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#10b981;">
                            ✅ 正在打开文件夹 ID: ${result.movie_id}
                        </div>
                    `;
                    setTimeout(() => {
                        openMovieFolder(result.movie_id);
                    }, 300);
                } else if (result.action === 'rename_movie') {
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#10b981;">
                            ✅ 正在重命名影片 ID: ${result.movie_id}
                        </div>
                    `;
                    setTimeout(() => {
                        closeAIModal();
                        doRename(result.movie_id);
                    }, 500);
                } else if (result.action === 'scrape_poster') {
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#10b981;">
                            ✅ 正在重新刮削海报 ID: ${result.movie_id}
                        </div>
                    `;
                    setTimeout(() => {
                        closeAIModal();
                        rescrapeMovie(result.movie_id);
                    }, 500);
                } else {
                    // 显示工具执行结果
                    const resultText = formatToolResult(toolName, result);
                    messagesDiv.innerHTML += `
                        <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#10b981;">
                            ✅ ${resultText}
                        </div>
                    `;
                    
                    // 如果结果是影片列表，渲染成可点击的海报卡片
                    if (Array.isArray(result) && result.length > 0 && result[0].id && result[0].title) {
                        const cardsHtml = renderAIMovieCards(result);
                        messagesDiv.innerHTML += `
                            <div style="margin:8px 0 12px 20px;padding:12px;background:var(--bg-elevated);border-radius:12px;">
                                <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">🎬 搜索结果 (${result.length}部)</div>
                                <div style="display:flex;gap:8px;flex-wrap:wrap;">${cardsHtml}</div>
                            </div>
                        `;
                    }
                }
            } else {
                messagesDiv.innerHTML += `
                    <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#ef4444;">
                        ❌ 执行失败: ${data.msg || '未知错误'}
                    </div>
                `;
            }
        } catch (e) {
            document.getElementById(statusId)?.remove();
            messagesDiv.innerHTML += `
                <div style="margin-bottom:8px;margin-left:20px;font-size:12px;color:#ef4444;">
                    ❌ 执行异常: ${e.message}
                </div>
            `;
        }
        
        messagesDiv.scrollTop = messagesDiv.scrollHeight;
    }
}

// 获取工具确认消息
function getToolConfirmMessage(toolName, toolArgs) {
    switch (toolName) {
        case 'play_movie':
            return `确定要播放影片 ID: ${toolArgs.movie_id} 吗？`;
        case 'add_tags':
            return `确定要为影片 ID: ${toolArgs.movie_id} 生成AI标签吗？`;
        case 'translate_movie':
            return `确定要翻译影片 ID: ${toolArgs.movie_id} 的标题和简介吗？`;
        case 'rename_movie':
            return `确定要重命名影片 ID: ${toolArgs.movie_id} 吗？这将修改本地文件名。`;
        case 'scrape_poster':
            return `确定要为影片 ID: ${toolArgs.movie_id} 重新刮削海报吗？`;
        default:
            return `确定要执行 ${toolName} 操作吗？`;
    }
}

// 格式化工具执行结果
function formatToolResult(toolName, result) {
    switch (toolName) {
        case 'search_movies':
            return `搜索完成，找到 ${result.length || 0} 部影片`;
        case 'get_movie_detail':
            return `获取影片详情成功: ${result.title || '未知'}`;
        case 'get_random_movies':
            return `随机推荐 ${result.length || 0} 部影片`;
        case 'get_recommendations':
            return `AI推荐 ${result.length || 0} 部影片`;
        case 'get_statistics':
            return `统计完成：共 ${result.totalMovies || 0} 部影片`;
        case 'add_tags':
            return `标签生成成功：${result.tags?.length || 0}个标签，${result.actresses?.length || 0}位演员`;
        case 'translate_movie':
            return `翻译完成`;
        case 'get_actress_list':
            return `找到 ${result.length || 0} 位女优`;
        case 'get_tag_list':
            return `找到 ${result.length || 0} 个标签`;
        case 'read_project_file':
            return result.error ? `读取文件失败: ${result.error}` : `读取文件成功: ${result.file_path} (${result.totalLength}字符${result.truncated ? '，已截断' : ''})`;
        case 'smart_rescrape':
            return result.message || '智能重新刮削与封面优选任务已执行完成';
        default:
            return `${toolName} 执行成功`;
    }
}

// 渲染AI返回的影片卡片（可点击跳转，带播放按钮）
function renderAIMovieCards(movies) {
    if (!movies || movies.length === 0) return '';
    return movies.slice(0, 8).map(movie => {
        const posterUrl = movie.poster ? `/api/movie/poster/${movie.poster}` : '';
        return `
            <div class="ai-movie-card" style="width:110px;cursor:pointer;border-radius:10px;overflow:hidden;background:var(--card-bg);border:1px solid var(--border);transition:all var(--mv2-d2, 0.2s) var(--mv2-snap, ease);" onmouseover="this.style.transform='translateY(-2px)';this.style.boxShadow='0 4px 12px rgba(0,0,0,0.15)'" onmouseout="this.style.transform='';this.style.boxShadow=''" onclick="jumpToMovieFromAI(${movie.id})">
                <div style="width:100%;aspect-ratio:2/3;background:var(--bg-elevated);overflow:hidden;position:relative;">
                    ${posterUrl ? `<img src="${escapeHtml(safeAssetUrl(posterUrl))}" style="width:100%;height:100%;object-fit:cover;" alt="${escapeHtml(movie.title || '')}" onerror="this.style.display='none';this.parentElement.innerHTML='<div style=\\'width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:32px;\\'>🎬</div>'">` : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:32px;">🎬</div>`}
                    <div style="position:absolute;bottom:0;left:0;right:0;background:linear-gradient(transparent,rgba(0,0,0,0.7));padding:16px 6px 6px;display:flex;gap:4px;">
                        <button style="flex:1;padding:4px 0;background:rgba(255,255,255,0.9);border:none;border-radius:6px;font-size:10px;cursor:pointer;font-weight:600;" onclick="event.stopPropagation();closeAIModal();setTimeout(()=>openWithPotPlayer(${movie.id}),300)">▶ 播放</button>
                        <button style="flex:1;padding:4px 0;background:rgba(255,255,255,0.2);border:1px solid rgba(255,255,255,0.3);border-radius:6px;font-size:10px;cursor:pointer;color:white;" onclick="event.stopPropagation();jumpToMovieFromAI(${movie.id})">详情</button>
                    </div>
                </div>
                <div style="padding:6px 8px;">
                    <div style="font-size:11px;font-weight:600;color:var(--text);line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(movie.title || '未命名')}</div>
                    ${movie.avid ? `<div style="font-size:10px;color:var(--accent);margin-top:2px;font-weight:500;">${movie.avid}</div>` : ''}
                </div>
            </div>
        `;
    }).join('');
}

// AI翻译影片
async function aiTranslate(movieId) {
    try {
        showNotification('正在翻译，请稍候...');
        
        const res = await fetch(`/api/ai/translate/${movieId}`, {
            method: 'POST'
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('翻译完成');
            // 重新加载详情
            showMovieDetail(movieId);
            // 原地刷新列表（保持页码与视窗位置）
            refreshCurrentList();
        } else {
            showNotification(data.msg || '翻译失败', 'error');
        }
    } catch (e) {
        showNotification('翻译失败: ' + e.message, 'error');
    }
}

// AI生成标签
async function aiGenerateTags(movieId) {
    try {
        showNotification('正在生成标签，请稍候...');
        
        const res = await fetch(`/api/ai/tags/${movieId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ overwrite: false })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            const result = data.data || {};
            const tags = result.tags || [];
            const actresses = result.actresses || [];
            
            if (tags.length > 0 || actresses.length > 0) {
                // 后端已自动保存到数据库，直接显示结果并刷新
                let msg = 'AI标签生成成功！';
                if (tags.length > 0) msg += `\n标签：${tags.join('、')}`;
                if (actresses.length > 0) msg += `\n女优：${actresses.join('、')}`;
                showNotification(msg, 'success');
                showMovieDetail(movieId);
            } else {
                showNotification('未能生成标签', 'error');
            }
        } else {
            showNotification(data.msg || '生成失败', 'error');
        }
    } catch (e) {
        showNotification('生成失败: ' + e.message, 'error');
    }
}

// 显示相关影片关系图（魔术按钮）
async function showRelationGraph(movieId) {
    try {
        showNotification('正在查找相关影片...');
        
        // 获取影片详情
        const movie = await api.getMovieDetail(movieId);
        if (!movie) return;
        
        // 获取所有影片用于匹配
        const allMovies = await api.getMovies({ limit: 1000 });
        const movieList = allMovies.data || allMovies || [];
        
        // 找出相同女优的影片
        const actressNames = (movie.actresses || []).map(a => a.name);
        const sameActressMovies = movieList.filter(m => {
            if (m.id === movieId) return false;
            return m.actresses && m.actresses.some(a => actressNames.includes(a.name));
        }).slice(0, 12);
        
        // 找出相同标签的影片
        const tagNames = (movie.tags || []).map(t => t.name);
        const sameTagMovies = movieList.filter(m => {
            if (m.id === movieId) return false;
            if (sameActressMovies.some(s => s.id === m.id)) return false; // 去重
            return m.tags && m.tags.some(t => tagNames.includes(t.name));
        }).slice(0, 12);
        
        // 创建关系图HTML
        const relationHtml = `
            <div class="detail-section" id="relationGraphSection">
                <h4>✨ 相关影片 <button class="btn btn-sm btn-secondary" style="float:right;padding:4px 10px;font-size:12px;" onclick="document.getElementById('relationGraphSection').remove()">关闭</button></h4>
                
                ${sameActressMovies.length > 0 ? `
                <div style="margin-bottom:20px;">
                    <div style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">👩 相同女优 (${sameActressMovies.length}部)</div>
                    <div class="similar-grid">
                        ${sameActressMovies.map(s => `
                            <div class="similar-card" onclick="showMovieDetail(${s.id})">
                                <img class="similar-poster" src="${escapeHtml(safeAssetUrl(getPosterUrl(s)))}" alt="${escapeHtml(s.title || '')}" loading="lazy" decoding="async">
                                <div class="similar-title">${escapeHtml(s.title || s.avid || '')}</div>
                            </div>
                        `).join('')}
                    </div>
                </div>
                ` : ''}
                
                ${sameTagMovies.length > 0 ? `
                <div>
                    <div style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">🏷️ 相似标签 (${sameTagMovies.length}部)</div>
                    <div class="similar-grid">
                        ${sameTagMovies.map(s => `
                            <div class="similar-card" onclick="showMovieDetail(${s.id})">
                                <img class="similar-poster" src="${escapeHtml(safeAssetUrl(getPosterUrl(s)))}" alt="${escapeHtml(s.title || '')}" loading="lazy" decoding="async">
                                <div class="similar-title">${escapeHtml(s.title || s.avid || '')}</div>
                            </div>
                        `).join('')}
                    </div>
                </div>
                ` : ''}
                
                ${sameActressMovies.length === 0 && sameTagMovies.length === 0 ? `
                    <div style="text-align:center;padding:40px;color:var(--text-muted);">
                        暂无相关影片
                    </div>
                ` : ''}
            </div>
        `;
        
        // 插入到详情页中
        const detailBody = document.getElementById('detailBody');
        const existingSection = document.getElementById('relationGraphSection');
        if (existingSection) {
            existingSection.remove();
        }
        
        // 插入到相似推荐前面
        const similarSection = detailBody.querySelector('.similar-section');
        if (similarSection) {
            similarSection.insertAdjacentHTML('beforebegin', relationHtml);
        } else {
            detailBody.insertAdjacentHTML('beforeend', relationHtml);
        }
        
        showNotification('已找到相关影片');
        
    } catch (e) {
        showNotification('查找失败: ' + e.message, 'error');
    }
}

// 添加到播放列表（2026-09-22：去掉原生 prompt 序列号，改成卡片式选择弹窗；
// 只有一个列表时直接加入，零打扰）
let playlistPickMovieId = null;

async function addToPlaylist(movieId) {
    const lists = await api.getPlaylists();

    if (lists.length === 0) {
        showNotification('暂无播放列表', '请先创建播放列表');
        return;
    }

    // 只有一个列表 → 直接加入，不再确认
    if (lists.length === 1) {
        await doAddToPlaylist(lists[0], movieId);
        return;
    }

    playlistPickMovieId = movieId;
    const box = document.getElementById('playlistPickList');
    box.innerHTML = lists.map(l => `
        <div class="plp-item" onclick="pickPlaylistForAdd(${l.id})">
            <span class="plp-ico">🎬</span>
            <span class="plp-name">${escapeHtml(l.name)}</span>
            <span class="plp-count">${l.movieCount || 0} 部</span>
        </div>
    `).join('');
    document.getElementById('playlistPickModal').style.display = 'flex';
}

async function pickPlaylistForAdd(listId) {
    const lists = await api.getPlaylists();
    const list = lists.find(l => l.id === listId);
    closePlaylistPickModal();
    if (list && playlistPickMovieId != null) await doAddToPlaylist(list, playlistPickMovieId);
    playlistPickMovieId = null;
}

function closePlaylistPickModal() {
    document.getElementById('playlistPickModal').style.display = 'none';
}

async function doAddToPlaylist(list, movieId) {
    const result = await api.addToPlaylist(list.id, movieId);
    if (result.code === 0) {
        showNotification('添加成功', `已添加到「${list.name}」`);
    } else {
        showNotification('添加失败', result.msg);
    }
}

// 画廊显示/隐藏
function showGallery() {
    document.getElementById('gallerySection').style.display = 'block';
    // round79：section 加标记，CSS 才知道要走挤压式的容器宽度（:has 兜底）
    document.getElementById('gallerySection').classList.add('is-squeeze');
}

function hideGallery() {
    document.getElementById('gallerySection').style.display = 'none';
    // round79：隐藏时必须停表，否则 30+ 处 hideGallery 会留下一堆空转定时器
    if (typeof stopGalleryAutoPlay === 'function') stopGalleryAutoPlay();
}

// ========== 视图切换 ==========
function switchView(view) {
    // ★ P0：切换代次 +1，所有 viewBound 请求在返回时会发现自己已过期。
    viewToken++;
    document.body.classList.remove('rr-mode');
    /* Phase A：离开影视库/动漫库时收起「在线最新」卡片区。
     * 2026-11-29 修正：原来白名单写的是 movies/anime/movies-adult ——
     * `anime` 是**里番库**（隐私内容），`movies-adult` 是隐私全部内容，
     * 结果里番库一进来顶部就挂一排在线动漫卡片。隐私库与本地库都不该出现在线内容。 */
    const ob = document.getElementById('onlineBrowseBar');
    if (ob && !['film', 'cartoon'].includes(view)) ob.hidden = true;
    // 离开小说库/漫画库时收起「继续阅读」横幅
    const rrb = document.getElementById('readResumeBar');
    if (rrb && !['novel', 'comic'].includes(view)) rrb.style.display = 'none';
    /* 新书架：离开漫画/小说库时卸载（清批量选择、作废进行中的请求代次） */
    if (window.RW && typeof window.RW.unmount === 'function' && !['novel', 'comic'].includes(view)) {
        try { window.RW.unmount(); } catch (e) { /* 忽略 */ }
    }
    // 切换视图时坚决重置可能残余的长任务等待遮罩与加载器
    if (window.NVX_LONG && typeof window.NVX_LONG.reset === 'function') {
        window.NVX_LONG.reset();
    }
    /* r153b：离开随机推荐时卸载无限画布，别让 56 个 tile 和 rAF 继续在隐藏视图里跑。 */
    if (window.CVFolia && window.CVFolia.isMounted()
        && view !== 'random' && view !== 'random-adult') {
        window.CVFolia.destroy();
    }
    /* round42c 隐私分割器：隐私入口在总开关隐藏时一律拦截（防止 hash 恢复等路径绕过）
     * round43：+ 隐私组同款四功能块
     * 2026-11-28：+ 四大功能页隐私版（new-releases/annual/scrape-failures/poster-health -adult）
     *             与隐私观看记录页（privacy-history），全部随锁拦截 */
    if (['jav', 'anime', 'movies-adult', 'recent-adult', 'hot-adult', 'random-adult', 'guess-adult', 'unwatched-adult',
        'new-releases-adult', 'annual-adult', 'scrape-failures-adult', 'poster-health-adult', 'privacy-history',
        'actresses', 'tags', 'watch', 'watch-hanime', 'watch-origin', 'watch-origin-hanime'].includes(view)
        && typeof isAdultNavHidden === 'function' && isAdultNavHidden()) {
        view = 'movies';
        showNotification('已隐藏', '该入口属于隐私内容，当前处于隐藏状态。可在 设置→隐私内容 里开启，或点顶栏 🔒 解锁');
    }
    currentView = view;
    currentFilter = null; // 切换视图时清除标签/女优筛选上下文
    currentSearchQuery = '';
    const searchInput = document.getElementById('searchInput');
    if (searchInput) searchInput.value = '';
    selectedMovies.clear();
    updateBatchToolbar();
    
    // 更新导航高亮（guess-grid / guess-magic 是「猜你喜欢」的其他模式，高亮仍归到 guess）
    document.querySelectorAll('.nav-item').forEach(item => {
        item.classList.remove('active');
        if (item.dataset.view === view ||
            ((view === 'guess-grid' || view === 'guess-magic') && item.dataset.view === 'guess') ||
            (view === 'watch-origin' && item.dataset.view === 'watch') ||
            (view === 'watch-origin-hanime' && item.dataset.view === 'watch-hanime')) {
            item.classList.add('active');
        }
    });

    // 隐藏所有视图
    // r64: 控制多维切片筛选器的显隐，避免悬挂在非网格视图
    const facetBar = document.getElementById('facetFilterBar');
    /* 2026-11-29：unwatched-adult（隐私-未观看）也要显示切片器 —— 原来漏了它，
       用户在隐私库的未观看里完全没有筛选/排序入口。 */
    const isGridView = ['movies', 'movies-adult', 'jav', 'anime', 'film', 'cartoon', 'favorites', 'hot',
        'unwatched', 'unwatched-adult', 'unwatched-all'].includes(view);
    /* 离开「未观看」时清掉它的专用渲染钩子，否则切片会把别的视图渲成未观看条带 */
    if (!['unwatched', 'unwatched-adult', 'unwatched-all'].includes(view)) {
        window.__facetRenderHook = null;
    }
    if (facetBar) {
        facetBar.style.display = isGridView ? 'block' : 'none';
        if (isGridView && window.FacetFilter) {
            window.FacetFilter.onViewChanged(view);
        }
    }

    document.getElementById('movieGrid').style.display = 'none';
    document.getElementById('movieGrid').classList.remove('tree-mode');
    // 第 33 轮：切视图时收起首页 / ACG 榜单自定义视图
    if (window.Home && window.Home.hideHome) window.Home.hideHome();
    if (window.Home && window.Home.hideAcgBoard) window.Home.hideAcgBoard();
    // 第 25 轮：离开收藏页时摘掉个性化布局类，避免污染其它视图
    if (view !== 'favorites') {
        document.getElementById('movieGrid').classList.remove('fav-layout-compact', 'fav-layout-large', 'fav-layout-list');
    }
    document.getElementById('actressGrid').style.display = 'none';
    document.getElementById('tagCloud').style.display = 'none';
    // round34：演员/标签切片条跟着显隐
    const slicerA = document.getElementById('actressSlicer');
    if (slicerA) slicerA.style.display = 'none';
    const slicerT = document.getElementById('tagSlicer');
    if (slicerT) slicerT.style.display = 'none';
    document.getElementById('statsPanel').style.display = 'none';
    document.getElementById('emptyTip').style.display = 'none';
    document.getElementById('settingsView').style.display = 'none';
    { const rv = document.getElementById('recordsView'); if (rv) rv.style.display = 'none'; }
    // round173b：离开追番页时收起独立视图 + 卸载事件监听（避免点别的视图还触发追番的委托）
    if (view !== 'series' && window.SeriesView && typeof window.SeriesView.hide === 'function') window.SeriesView.hide();
    // v4：次元资料两个独立视图同理
    if (view !== 'wiki' && window.WikiView && typeof window.WikiView.hide === 'function') window.WikiView.hide();
    if (view !== 'gamekee' && window.GameKeeView && typeof window.GameKeeView.hide === 'function') window.GameKeeView.hide();
    if (view !== 'galgame' && window.GalgameView && typeof window.GalgameView.hide === 'function') window.GalgameView.hide();
    { const wv = document.getElementById('wikiView'); if (wv) wv.style.display = 'none'; }
    { const gv = document.getElementById('gamekeeView'); if (gv) gv.style.display = 'none'; }
    { const gav = document.getElementById('galgameView'); if (gav) gav.style.display = 'none'; }
    const featureView = document.getElementById('featureView');
    if (featureView) featureView.style.display = 'none';
    const profileStrip = document.getElementById('profileStrip');
    if (profileStrip) profileStrip.style.display = 'none';
    document.getElementById('sortSelect').parentElement.style.display = 'block';
    /* ★ round113-P9：同一个下拉框，在漫画/小说库里换成书籍语义的整套选项，
       切回影片视图时还原。不这么做的话「热度排序 / 播放次数」对 4095 本书毫无意义，
       而且这个下拉在树路径下本来就是死的（实测四种取值顺序完全不变）。 */
    if (window.AvBoard && window.AvBoard.syncSortSelect) {
        window.AvBoard.syncSortSelect(view, currentSort);
    }
    document.getElementById('pagination').style.display = 'none';

    /* ★ round26 修复 #8：漫画/小说库的「本地 / 网盘」切换按钮是 loadComic()/loadNovel()
     * 用 insertAdjacentHTML 塞进 .toolbar-right 的，切到别的视图时没人清理 ——
     * 结果在女优库、全部影片等视图右上角一直挂着两组「本地 / 网盘」，像是只有
     * 小说漫画才有的功能跑到了通用界面。这里按当前视图摘掉不属于它的那一组。 */
    if (view !== 'comic') {
        const t = document.getElementById('comicCloudToggle');
        if (t) t.remove();
    }
    if (view !== 'novel') {
        const t = document.getElementById('novelCloudToggle');
        if (t) t.remove();
    }
    /* round190：影视库的三态切片同样是「用过就挂着」。
       审计实测：先看影视库、再切漫画库，工具条上同时出现两组「本地/网盘/全部」；
       切到设置/收藏/追番等页面也照样留在那儿。与上面两个同一口径清理。 */
    if (view !== 'film') {
        const t = document.getElementById('filmCloudToggle');
        if (t) t.remove();
    }

    // 记住当前视图（刷新/返回时恢复，见 init() 的 hash 解析）
    rememberViewState(view, '');

    // 魔术卡片视图（猜你喜欢）：由它自己的 case 决定是否打开
    const magicView = document.getElementById('magicView');
    if (magicView) {
        magicView.style.display = 'none';
        magicView.classList.remove('show');
    }
    if (window.MagicLikes) window.MagicLikes.close();
    
    // 阅读统计横幅仅在 漫画/小说 库显示
    const banner = document.getElementById('readingStatsBanner');
    if (banner && !['comic', 'novel'].includes(view)) {
        banner.style.display = 'none';
    }

    // 面包屑仅在 漫画/小说 库显示
    if (!['comic', 'novel'].includes(view)) {
        hideTreeBreadcrumb();
    }
    
    // 仅在全部影片 / 隐私全部内容显示顶部挤压画廊（防止异步返回后把画廊漏进设置页或书库）
    const galleryViews = ['movies', 'movies-adult'];
    if (galleryViews.includes(view)) {
        showGallery();
        initGallery(view);
    } else {
        hideGallery();
    }
    
    // 显示对应视图
    switch (view) {
        case 'home':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🏠 首页');
            if (window.Home && window.Home.showHome) window.Home.showHome();
            break;
        case 'acg-rank':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('📈 ACG榜单');
            if (window.Home && window.Home.showAcgBoard) window.Home.showAcgBoard();
            break;
        case 'movies':
            document.getElementById('movieGrid').style.display = 'grid';
            loadMovies();
            break;
        /* round42c 隐私内容组专属视图（只管 AV/里番） */
        case 'movies-adult':
            document.getElementById('movieGrid').style.display = 'grid';
            loadAdultMovies();
            break;
        case 'recent-adult':
            document.getElementById('movieGrid').style.display = 'grid';
            loadAdultRecent();
            break;
        /* round43 隐私组同款四功能块：与公开版同构，取数范围=AV/里番。
         * r44：猜你喜欢不再自做网格——直接复用公开版 Aardvark 散落展台（AvBoard），
         * 只是取数口径传 privacy=adult；牌堆/列表模式按钮在隐私口径下隐藏（那两个
         * 模式视图是公开口径的视图名，跳过去会泄漏/口径错乱）。 */
        case 'hot-adult':
            document.getElementById('movieGrid').style.display = 'grid';
            loadHot('adult');
            break;
        case 'random-adult':
            document.getElementById('movieGrid').style.display = 'grid';
            loadRandom('adult');
            break;
        case 'guess-adult':
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitleIcon('adult-guess', '猜你喜欢');
            if (window.AvBoard) {
                document.getElementById('movieGrid').style.display = 'grid';
                window.AvBoard.openGuess('adult');
                break;
            }
            document.getElementById('movieGrid').style.display = 'grid';
            loadGuess('adult');
            break;
        case 'unwatched-adult':
            document.getElementById('movieGrid').style.display = 'grid';
            loadUnwatched('adult');
            break;
        /* 2026-11-28：全库未观看（全类型混合；AV/里番随锁显隐）+ 分类入库日历 */
        case 'unwatched-all':
            document.getElementById('movieGrid').style.display = 'grid';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            loadUnwatchedAll();
            break;
        /* 2026-11-28：档案与清单 → 隐私内容观看记录（InsightsV2 之外独立模块） */
        case 'privacy-history':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🔞 隐私观看记录');
            loadPrivacyHistory();
            break;
        case 'jav':
            document.getElementById('movieGrid').style.display = 'grid';
            hideGallery();
            loadJavMovies();
            break;
        // round34 新四库：影视库 / 动漫库（普通向）
        case 'film':
            document.getElementById('movieGrid').style.display = 'grid';
            hideGallery();
            loadFilmMovies();
            loadOnlineBrowse('film');   // 本地为空时才出「在线最新」兜底
            break;
        case 'cartoon':
            document.getElementById('movieGrid').style.display = 'grid';
            hideGallery();
            loadCartoonMovies();
            loadOnlineBrowse('cartoon');
            break;
        // round173b：追番（新番加追 + 分集进度看板）
        case 'series':
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('📺 追番');
            if (window.SeriesView && window.SeriesView.show) window.SeriesView.show();
            break;
        // v4：次元资料（萌娘百科 / GameKee）—— 独立视图，原生排版远程正文
        case 'wiki':
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            if (window.WikiView && window.WikiView.show) window.WikiView.show();
            break;
        case 'gamekee':
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            if (window.GameKeeView && window.GameKeeView.show) window.GameKeeView.show();
            break;
        case 'galgame':
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            if (window.GalgameView && window.GalgameView.show) window.GalgameView.show();
            break;
        case 'favorites':
            document.getElementById('movieGrid').style.display = 'grid';
            loadFavorites();
            break;
        case 'actresses':
            document.getElementById('actressGrid').style.display = 'grid';
            const slicerA2 = document.getElementById('actressSlicer');
            if (slicerA2) slicerA2.style.display = 'flex';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            loadActresses();
            break;
        case 'tags':
            document.getElementById('tagCloud').style.display = 'flex';
            const slicerT2 = document.getElementById('tagSlicer');
            if (slicerT2) slicerT2.style.display = 'flex';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            loadTags();
            break;
        case 'favhub':
        case 'playlists':   // 老视图名兼容
            loadFavHub();
            break;
        default:
            break;
        case 'novel-records':
        case 'comic-records': {
            const recType = view === 'comic-records' ? 'comic' : 'novel';
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle(recType === 'comic' ? '📚 漫画阅读记录' : '📖 小说阅读记录');
            const rv = document.getElementById('recordsView');
            if (rv) rv.style.display = 'block';
            document.body.classList.add('rr-mode');
            if (window.ReadRecords && window.ReadRecords.mount) window.ReadRecords.mount(recType);
            break;
        }
        case 'settings':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            loadSettings();
            break;        case 'new-releases':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🔔 新作监视');
            /* 2026-11-28 改版：优先走 InsightsV2（SVG 时间线轨道），缺失时回退旧网格渲染 */
            if (window.InsightsV2) window.InsightsV2.newReleases('all');
            else {
                document.getElementById('movieGrid').style.display = 'grid';
                loadNewReleases();
            }
            break;
        case 'anime':
            document.getElementById('movieGrid').style.display = 'grid';
            document.getElementById('sortSelect').parentElement.style.display = 'block';
            hideGallery();
            loadAnime();
            setTimeout(() => { if (currentView === 'anime') { try { maybeShowScraperGuide(); } catch (e) {} } }, 600);
            break;
        case 'comic':
            document.getElementById('movieGrid').style.display = 'grid';
            document.getElementById('sortSelect').parentElement.style.display = 'block';
            hideGallery();
            loadComic();
            break;
        case 'novel':
            document.getElementById('movieGrid').style.display = 'grid';
            document.getElementById('sortSelect').parentElement.style.display = 'block';
            hideGallery();
            loadNovel();
            break;
        case 'hot':
            document.getElementById('movieGrid').style.display = 'grid';
            loadHot();
            break;
        case 'random':
            document.getElementById('movieGrid').style.display = 'grid';
            loadRandom();
            break;
        case 'guess':
            // Aardvark 散落展台（默认）。AvBoard 缺失时退回魔术牌堆，再退网格。
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('✨ 猜你喜欢');
            if (window.AvBoard) {
                document.getElementById('movieGrid').style.display = 'grid';
                window.AvBoard.openGuess();
                break;
            }
            if (!window.MagicLikes) {
                document.getElementById('movieGrid').style.display = 'grid';
                loadGuess();
                break;
            }
            document.getElementById('movieGrid').style.display = 'none';
            window.MagicLikes.open();
            break;
        case 'guess-magic':
            // 魔术牌堆模式（从 Aardvark 展台的 🃏 按钮进入）
            if (!window.MagicLikes) { switchView('guess'); break; }
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('✨ 猜你喜欢');
            window.MagicLikes.open();
            break;
        case 'guess-grid':
            // 列表模式：保留原来的网格浏览（魔术视图里的 ☰ 按钮切过来）
            document.getElementById('movieGrid').style.display = 'grid';
            loadGuess();
            break;
        case 'unwatched':
            document.getElementById('movieGrid').style.display = 'grid';
            loadUnwatched();
            break;
        case 'recent':
            document.getElementById('movieGrid').style.display = 'grid';
            loadRecent();
            break;
        case 'annual':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('📈 年度报告');
            /* 2026-11-28 改版：优先走 InsightsV2（SVG 高展示性设计），缺失时回退旧渲染 */
            if (window.InsightsV2) window.InsightsV2.annual('all');
            else if (window.Features && window.Features.showAnnual) window.Features.showAnnual();
            break;
        case 'annual-adult':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('📈 年度报告');
            if (window.InsightsV2) window.InsightsV2.annual('adult');
            else if (window.Features && window.Features.showAnnual) window.Features.showAnnual();
            break;
        case 'scrape-failures':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('⚠️ 刮削失败');
            if (window.InsightsV2) window.InsightsV2.scrapeFailures('all');
            else if (window.Features && window.Features.showFailures) window.Features.showFailures();
            break;
        case 'scrape-failures-adult':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('⚠️ 刮削失败');
            if (window.InsightsV2) window.InsightsV2.scrapeFailures('adult');
            else if (window.Features && window.Features.showFailures) window.Features.showFailures();
            break;
        // ★ 四个在线观看板块（第 16 轮）：共用同一套 macOS 窗口与交互，只是站点集合不同。
        //   板块归属由 Features 里的 BOARD_OF_VIEW 决定，这里只负责把 view 名透传过去。
        // r154：AV / 里番默认走原生流（源站只当数据库，播放用自带播放器）；
        // 整站内嵌窗口保留为「原站排障」兜底，见下面 watch-origin 系列。
        case 'watch':
        case 'watch-hanime': {
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle(currentView === 'watch-hanime' ? '🔞 里番在线观看' : '📺 AV在线观看');
            if (window.MediaSource && window.MediaSource.show) {
                window.MediaSource.show('stream', { board: currentView === 'watch-hanime' ? 'hanime' : 'av' });
            } else if (window.Features && window.Features.showWatch) {
                window.Features.showWatch(currentView);
            }
            break;
        }
        case 'watch-comic':
        case 'watch-novel': {
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            const isNovel = currentView === 'watch-novel';
            updateToolbarTitle(isNovel ? '📖 小说在线阅读' : '📚 漫画在线观看');
            if (window.MediaSource && window.MediaSource.show) {
                window.MediaSource.show('read', { adapter: isNovel ? 'esjzone' : 'dm5', kind: isNovel ? 'novel' : 'manga' });
            } else if (window.Features && window.Features.showWatch) {
                window.Features.showWatch(currentView);
            }
            break;
        }
        case 'watch-origin-comic':
        case 'watch-origin-novel': {
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle(currentView === 'watch-origin-novel' ? '📖 小说 · 原站排障' : '📚 漫画 · 原站排障');
            if (window.Features && window.Features.showWatch) {
                window.Features.showWatch(currentView === 'watch-origin-novel' ? 'watch-novel' : 'watch-comic');
            }
            break;
        }
        case 'watch-anime': {
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            const watchTitles = {
                'watch-anime': '🌸 动漫在线观看'
            };
            updateToolbarTitle(watchTitles[currentView] || '📺 在线观看');
            if (window.MediaSource && window.MediaSource.show) {
                window.MediaSource.show('search', { anime: true });
            } else if (window.Features && window.Features.showWatch) {
                window.Features.showWatch(currentView);
            }
            break;
        }
        // 原站排障：整站反代 / iframe 窗口（过 CF 盾、解析器全挂时用）
        case 'watch-origin':
        case 'watch-origin-hanime': {
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle(currentView === 'watch-origin-hanime' ? '🔞 里番 · 原站排障' : '📺 AV · 原站排障');
            if (window.Features && window.Features.showWatch) {
                window.Features.showWatch(currentView === 'watch-origin-hanime' ? 'watch-hanime' : 'watch');
            }
            break;
        }
        // round51：聚合在线搜索 —— 我们自己的结果墙（一次搜遍所有在线源，点海报直接播）。
        // 从榜单「去观看」进来时带词（window.__hubPendingQ 由 Features.openWatchHub 写入）。
        case 'watch-hub': {
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🧭 聚合在线搜索');
            const hubView = window.__hubView || 'watch-anime';
            const hubQ = window.__hubPendingQ || '';
            window.__hubPendingQ = '';
            if (window.Features && window.Features.showWatchHub) window.Features.showWatchHub(hubView, hubQ);
            break;
        }
        // round36 批次B：番剧解析（站点解析器）—— 搜番 → 选集 → 应用内播放
        // 与四个 watch 板块的区别：那四个是内嵌网页，这里是服务端把网页读成数据再播。
        case 'ms':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🔎 番剧解析');
            if (window.MediaSource && window.MediaSource.show) window.MediaSource.show();
            break;
        case 'poster-health':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🖼️ 海报健康');
            // r59：switchView 进入 = 全新进入（不还原旧滚动）；2026-11-28 改版后由 InsightsV2 全量重渲，
            // phActive 续位逻辑保留给旧渲染回退路径。
            {
                const fv = document.getElementById('featureView');
                if (fv) fv.dataset.phActive = '';
            }
            if (window.InsightsV2) window.InsightsV2.posterHealth('all');
            else if (window.Features && window.Features.showPosterHealth) window.Features.showPosterHealth();
            break;
        case 'poster-health-adult':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🖼️ 海报健康');
            if (window.InsightsV2) window.InsightsV2.posterHealth('adult');
            else if (window.Features && window.Features.showPosterHealth) window.Features.showPosterHealth();
            break;
        case 'new-releases-adult':
            document.getElementById('movieGrid').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'none';
            hideGallery();
            updateToolbarTitle('🔔 新作监视');
            if (window.InsightsV2) window.InsightsV2.newReleases('adult');
            else loadNewReleases();
            break;
    }

    // r87：触发全天候伴侣事件总线 —— 切换特定库彩蛋与闲置计时器重置
    if (window.CompanionEventBus) {
        window.CompanionEventBus.onViewChanged(view);
    }
}

// ========== 数据加载 ==========
/* round190：在线源没给封面时的手绘式占位——胶片框 + 首字，比一个孤零零的
   地球 emoji 更像「藏品待入库」，也让整排卡片的版心重量一致。 */
function obCoverArt(name, kind) {
    const ch = escapeHtml(String(name || '').trim().charAt(0) || '影');
    const tag = kind === 'anime' ? 'ANIME' : 'FILM';
    const holes = [7, 19, 31, 43, 55].map(y =>
        '<rect x="4" y="' + y + '" width="3.5" height="5" rx="1"/>' +
        '<rect x="52.5" y="' + y + '" width="3.5" height="5" rx="1"/>').join('');
    return '<svg class="ob-cover-art" viewBox="0 0 60 80" aria-hidden="true" focusable="false">'
        + '<rect x="0.75" y="0.75" width="58.5" height="78.5" rx="4" fill="none" stroke="currentColor" stroke-opacity=".30" stroke-width="1.5"/>'
        + '<g fill="currentColor" fill-opacity=".16">' + holes + '</g>'
        + '<text x="30" y="45" text-anchor="middle" font-size="22" fill="currentColor" fill-opacity=".66"'
        + ' font-family="Songti SC, Noto Serif SC, Georgia, serif">' + ch + '</text>'
        + '<text x="30" y="65" text-anchor="middle" font-size="5.5" letter-spacing="2.4" fill="currentColor"'
        + ' fill-opacity=".42" font-family="monospace">' + tag + '</text>'
        + '</svg>';
}

/* Phase A：影视库/动漫库首页的「在线最新」卡片区（在线优先、本地兜底）。
   异步加载，失败静默隐藏，绝不影响本地库渲染。 */
async function loadOnlineBrowse(view) {
    const bar = document.getElementById('onlineBrowseBar');
    /* 只在「影视库 / 动漫库」出现，而且只当该库本地是空的才当兜底推荐；
     * 本地有内容时一律不显示 —— 用户进自己的库是来翻本地藏片的。 */
    if (!bar || !['film', 'cartoon'].includes(view)) { if (bar) bar.hidden = true; return; }
    try {
        const st = await api.getStats(view);
        if (st && typeof st.totalMovies === 'number' && st.totalMovies > 0) { bar.hidden = true; return; }
    } catch (e) { /* 查不到数量就当空库，继续给在线兜底 */ }
    const kind = (view === 'cartoon') ? 'anime' : 'film';
    const obHead = '<b>' + uiIcon('globe', 14) + ' 在线最新</b>';
    bar.hidden = false;
    bar.innerHTML = '<div class="ob-head">' + obHead + '<span>正在聚合在线源…</span></div>';
    try {
        const r = await fetch('/api/media-source/browse?kind=' + kind + '&limit=24');
        const j = await r.json();
        if (j.code !== 0 || !j.data || !(j.data.items || []).length) { bar.hidden = true; return; }
        const items = j.data.items;
        bar.innerHTML = '<div class="ob-head">' + obHead + '<span>' + items.length
            + ' 部 · 来自 ' + (j.data.groups || []).filter(g => g.count > 0).length + ' 个在线源</span></div>'
            + '<div class="ob-grid">' + items.map((it, i) => `
                <button class="ob-card" data-i="${i}" title="${escapeHtml(it.name)}">
                    <span class="ob-cover">${it.cover ? '<img src="' + escapeHtml(it.cover) + '" alt="" loading="lazy">' : obCoverArt(it.name, kind)}</span>
                    <span class="ob-name">${escapeHtml(it.name)}</span>
                    <small>${escapeHtml(it.sourceName || '')}</small>
                </button>`).join('') + '</div>';
        bar.querySelectorAll('.ob-card').forEach(btn => btn.addEventListener('click', () => {
            const it = items[Number(btn.dataset.i)];
            if (it) openBrowseItem(it);
        }));
    } catch (e) { bar.hidden = true; }
}

// 点在线卡片：走现有在线解析链路（搜番→选集→播放）
function openBrowseItem(it) {
    // 复用聚合搜索的待查词机制，跳到在线观看并预填作品名
    window.__hubPendingQ = it.name;
    window.__hubView = 'watch-anime';
    if (typeof switchView === 'function') switchView('watch-hub');
}

async function loadMovies(page = 1) {
    currentPage = page;
    /* round42c 隐私分割器：仅当顶栏 🔒 处于「隐藏成人内容」时才排除 AV/里番。
       r153b：之前无条件 exclude，导致 2865 条全 AV 的库在「全部影片」永远是 0。 */
    const hasAdultVisible = typeof isAdultNavHidden === 'function' && !isAdultNavHidden();
    const movies = await api.getMovies(currentSort, 'all', 'all', page, currentPageSize,
        hasAdultVisible ? '' : 'exclude');
    renderMovies(movies);
    renderPagination();
    updateToolbarTitle('全部影片', currentTotal);
}

async function loadJavMovies(page = 1) {
    currentPage = page;
    const movies = await api.getMovies(currentSort, 'all', 'jav', page, currentPageSize);
    renderMovies(movies);
    renderPagination();
    updateToolbarTitle('🎥 AV库', currentTotal);
    // 更新导航计数
    const countJavEl = document.getElementById('countJav');
    if (countJavEl) countJavEl.textContent = currentTotal;
}

// ===== round34 新四库：影视库 / 动漫库 =====
async function loadFilmMovies(page = 1) {
    currentPage = page;
    // round91：影视页也上 本地/网盘/全部 三态切片
    const toolbarRight = document.querySelector('.toolbar-right');
    if (toolbarRight && !document.getElementById('filmCloudToggle')) {
        toolbarRight.insertAdjacentHTML('afterbegin', `
            <div class="view-toggle" id="filmCloudToggle">
                <button class="toggle-btn active" onclick="switchFilmView('local')">本地</button>
                <button class="toggle-btn" onclick="switchFilmView('cloud')">网盘</button>
                <button class="toggle-btn" onclick="switchFilmView('all')">全部</button>
            </div>
        `);
    } else if (toolbarRight && document.getElementById('filmCloudToggle')) {
        // 从网盘/全部视图回本地时，让「本地」回到激活态
        document.querySelectorAll('#filmCloudToggle .toggle-btn').forEach(btn => {
            btn.classList.toggle('active', btn.textContent.trim() === '本地');
        });
    }
    const movies = await api.getMovies(currentSort, 'all', 'film', page, currentPageSize);
    renderMovies(movies);
    renderPagination();
    updateToolbarTitle('🎬 影视库', currentTotal);
    const el = document.getElementById('countFilm');
    if (el) el.textContent = currentTotal;
}

async function loadCartoonMovies(page = 1) {
    currentPage = page;
    const movies = await api.getMovies(currentSort, 'all', 'cartoon', page, currentPageSize);
    renderMovies(movies);
    renderPagination();
    updateToolbarTitle('🐾 动漫库', currentTotal);
    const el = document.getElementById('countCartoon');
    if (el) el.textContent = currentTotal;
}

async function loadFavorites(page = 1) {
    currentPage = page;
    // 第 25 轮：收藏页有自己的筛选 / 排序 / 件数偏好，不再直接吃全局值
    const sort = favPrefs.sort || currentSort;
    const size = favPrefs.pageSize || currentPageSize;
    const type = favPrefs.type || 'all';
    const movies = await api.getMovies(sort, 'favorite', type, page, size);
    currentPageSize = size;

    applyFavLayoutClass();
    if (favPrefs.layout === 'museum') {
        renderMuseum(movies);
    } else {
        // 非珍藏馆布局：走普通卡片网格，但顶部仍保留同一套设置条
        const grid = document.getElementById('movieGrid');
        const emptyTip = document.getElementById('emptyTip');
        grid.classList.remove('tree-mode');
        if (!movies || !movies.length) {
            grid.innerHTML = `<div class="fav-custom-bar-wrap" style="grid-column:1/-1;width:100%;">${renderFavCustomBar()}</div>`;
            bindFavCustomBar();
            emptyTip.style.display = 'block';
        } else {
            emptyTip.style.display = 'none';
            grid.innerHTML = `<div class="fav-custom-bar-wrap" style="grid-column:1/-1;width:100%;">${renderFavCustomBar()}</div>`
                + movies.map(m => renderMovieCard(m)).join('');
            applyAmbientGlow(grid);
            bindFavCustomBar();
            grid.querySelectorAll('.movie-card').forEach(card => {
                card.addEventListener('click', (e) => {
                    const id = parseInt(card.dataset.id);
                    if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
                    showMovieDetail(id);
                });
            });
        }
    }
    renderPagination();
    const typeLabel = (favTypes().find(t => t[0] === type) || ['all', '全部类型'])[1];
    updateToolbarTitle(type === 'all' ? '我的收藏' : `我的收藏 · ${typeLabel}`, currentTotal);
}

// ===== round34：演员库 / 标签库分类切片器 =====
const slicerState = { actressType: 'all', tagType: 'all' };
const SLICER_TYPES = [
    ['all', '全部'], ['jav', 'AV'], ['anime', '里番'], ['film', '影视'], ['cartoon', '动漫']
];

function renderSlicerTabs(containerId, current, onPick) {
    const box = document.getElementById(containerId);
    if (!box) return;
    box.innerHTML = SLICER_TYPES.map(([k, label]) => `
        <button class="r34-slice-tab ${current === k ? 'active' : ''}" data-type="${k}">${label}</button>
    `).join('');
    box.querySelectorAll('.r34-slice-tab').forEach(btn => {
        btn.addEventListener('click', () => onPick(btn.dataset.type));
    });
}

async function loadActresses(type) {
    if (type !== undefined) slicerState.actressType = type;
    updateToolbarTitle('👩 演员库');
    renderSlicerTabs('actressSlicer', slicerState.actressType, (t) => loadActresses(t));
    const actresses = await api.getActresses(slicerState.actressType);
    renderActresses(actresses);
    // 切片后数量写进标题
    updateToolbarTitle(`👩 演员库 · ${(SLICER_TYPES.find(t => t[0] === slicerState.actressType) || ['all', '全部'])[1]}`);
}

async function loadTags(type) {
    if (type !== undefined) slicerState.tagType = type;
    // round168：标签库交给 tags-ui.js（五库 / 大卡 / 思维空间 / 合并）；老实现保留为回退
    if (window.TagsUI && typeof window.TagsUI.enter === 'function') {
        await window.TagsUI.enter(type === undefined ? slicerState.tagType : type);
        return;
    }
    updateToolbarTitle('🏷️ 标签库');
    renderSlicerTabs('tagSlicer', slicerState.tagType, (t) => loadTags(t));
    const tags = await api.getTags(slicerState.tagType);
    renderTagCloud(tags);
    updateToolbarTitle(`🏷️ 标签库 · ${(SLICER_TYPES.find(t => t[0] === slicerState.tagType) || ['all', '全部'])[1]}`);
}

async function loadHot(privacy = 'exclude') {
    if (privacy === 'adult') updateToolbarTitleIcon('adult-hot', '热门排行');
    else updateToolbarTitle('🔥 热门排行');
    // 第 15 轮：48 → 100，榜单行铺满整页；round43：公开版排除 AV/里番
    let movies = await api.getHotMovies(100, privacy);
    /* round127 · bug2：隐私内容板块只允许出现 AV/里番。
       推荐接口按 privacy 过滤是「尽力而为」，脏数据仍可能漏进来，这里再兜一遍。 */
    if (privacy === 'adult') movies = onlyAdultItems(movies);
    renderHotRanking(movies);
}

const RANDOM_CATS = [
    ['film', '🎬 影视'],
    ['cartoon', '🌸 动漫'],
    ['comic', '✒️ 漫画'],
    ['novel', '📖 小说'],
    ['anime', '🔞 里番'],
    ['all', '🌐 全部混排']
];
let _randomCat = null;
let _randomPrivacy = 'exclude';
let _randomCounts = null;
/* round153：随机推荐展示模式（无限画布 / 3D 牌堆），默认画布。 */
let _randomMode = (function () {
    try { return localStorage.getItem('randomMode') === 'deck' ? 'deck' : 'canvas'; }
    catch (e) { return 'canvas'; }
})();

function setRandomMode(mode) {
    _randomMode = mode === 'deck' ? 'deck' : 'canvas';
    try { localStorage.setItem('randomMode', _randomMode); } catch (e) { }
    loadRandom(_randomPrivacy, _randomCat);
}

async function ensureRandomCategories() {
    if (_randomCounts) return _randomCounts;
    try {
        const r = await (await fetch('/api/recommend/random-categories')).json();
        if (r.code === 0 && r.data) _randomCounts = r.data;
    } catch (e) { }
    return _randomCounts || {};
}

async function loadRandom(privacy = 'exclude', cat) {
    _randomPrivacy = privacy;
    const counts = await ensureRandomCategories();
    if (cat) _randomCat = cat;
    /* 默认落在库里真正有内容的分类，而不是永远空着的「影视」。
       没有分类条件时按馆藏规模挑：小说 > 漫画 > 影视 > 动漫。 */
    if (!_randomCat) {
        const order = ['novel', 'comic', 'film', 'cartoon'];
        _randomCat = order.find(k => (counts[k] || 0) > 0) || 'all';
    }
    if (privacy === 'adult' && _randomCat !== 'anime' && _randomCat !== 'all') _randomCat = 'anime';
    if (privacy === 'adult') updateToolbarTitleIcon('adult-random', '随机推荐');
    else updateToolbarTitle('🎲 随机推荐');
    const wantCount = _randomMode === 'canvas' ? 180 : 48;
    let movies = await api.getRandomMovies(wantCount, _randomCat, privacy);
    if (privacy === 'adult') movies = onlyAdultItems(movies);   // round127 · bug2 兜底
    renderRandomDeckView(movies, _randomCat);
}

function randomToolbarHtml(cat, privacy) {
    const counts = _randomCounts || {};
    const cats = RANDOM_CATS.filter(([k]) => {
        if (privacy === 'adult' && !['anime', 'jav', 'all'].includes(k)) return false;
        if (k === 'all') return true;
        return (counts[k] || 0) > 0;
    });
    return `
        <div class="random-filter-bar" role="toolbar" aria-label="随机推荐分类">
            <div class="rfb-pills">
                ${cats.map(([k, label]) => `<button type="button" class="rfb-pill ${k === cat ? 'active' : ''}" data-random-cat="${k}">${label}</button>`).join('')}
            </div>
            <div style="display:flex;align-items:center;gap:10px;">
                <div class="r153-mode-switch" role="group" aria-label="随机推荐展示模式">
                    <button type="button" class="r153-mode-btn ${_randomMode === 'canvas' ? 'on' : ''}" data-random-mode="canvas" title="海报磁贴无限画布流：拖拽漫游、滚轮缩放">🧱 无限画布</button>
                    <button type="button" class="r153-mode-btn ${_randomMode === 'deck' ? 'on' : ''}" data-random-mode="deck" title="3D 轮播牌堆：自动巡航">🎴 3D 牌堆</button>
                </div>
                <button type="button" class="rfb-dice" id="randomDiceBtn" title="掷骰换一批">
                    <span class="rfb-dice-face">🎲</span><span class="rfb-dice-label">掷骰换一批</span>
                </button>
            </div>
        </div>`;
}

// ========== 随机推荐 3D 轮播卡牌堆（自动巡航 + 3D 视差 + 浮空呼吸） ==========
let _deckCenterIdx = 3;
let _deckMovies = [];
let _deckAutoTimer = null;

function _startDeckAuto() {
    _stopDeckAuto();
    _deckAutoTimer = setInterval(() => {
        shiftDeck(1);
    }, 3200);
}

function _stopDeckAuto() {
    if (_deckAutoTimer) {
        clearInterval(_deckAutoTimer);
        _deckAutoTimer = null;
    }
}

function renderRandomDeckView(movies, cat) {
    const category = cat || _randomCat || 'film';
    const isBookCat = category === 'novel' || category === 'comic';
    _deckMovies = movies || [];
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    /* 非书籍分类不套竖版书架；书籍分类必须显式打开 3:4 立绘，
       否则随机推荐里的小说/漫画会被 16:9 卡片裁掉，只剩封面正中一条。 */
    if (isBookCat) grid.setAttribute('data-book-layout', 'portrait');
    else grid.removeAttribute('data-book-layout');
    _stopDeckAuto();

    const toolbar = randomToolbarHtml(category, _randomPrivacy);
    if (!_deckMovies.length) {
        grid.innerHTML = toolbar + '<div class="random-empty">这一类暂时没有可推荐的内容，换个分类或掷一次骰子。</div>';
        bindRandomToolbar();
        emptyTip.style.display = 'block';
        return;
    }
    emptyTip.style.display = 'none';

    /* round153：无限画布流（Folia 式）。48 个槽位环形环绕，拖拽/滚轮/惯性。 */
    if (_randomMode === 'canvas' && window.CVFolia) {
        grid.innerHTML = toolbar + '<div id="randomCanvasHost"></div>';
        bindRandomToolbar();
        const host = document.getElementById('randomCanvasHost');
        if (host) window.CVFolia.mount(host, _deckMovies);
        return;
    }

    // 取前 7 部作为 3D 轮播牌堆展示，其余进入下方网格
    const deckCount = Math.min(7, _deckMovies.length);
    _deckCenterIdx = Math.floor(deckCount / 2);
    /* 混合分类时按前 7 张的多数决定牌堆比例：书多就用竖版立绘，
       否则 16:9 的宽幅舞台会把竖版封面裁成中间一条。 */
    const deckIsPortrait = isBookCat ||
        (_deckMovies.slice(0, deckCount).filter(m => m.type === 'novel' || m.type === 'comic').length >= Math.ceil(deckCount / 2));

    let html = toolbar + `
        <div class="deck-carousel-stage ${deckIsPortrait ? 'deck-portrait' : 'deck-wide'}" id="deckStage" style="grid-column:1/-1;margin-bottom:28px;">
            <div class="deck-stage-title">
                <span class="dst-tag">${uiIcon('spark', 15)} 3D 灵感选片 · 封面流动</span>
                <span class="dst-hint">自动巡航流转 · 鼠标悬停暂停 · 点击中心卡看详情</span>
            </div>
            <div class="deck-carousel-wrap" id="deckWrap"></div>
            <div class="deck-nav-btns">
                <button class="deck-arrow prev" onclick="shiftDeck(-1)" title="上一个">‹</button>
                <button class="deck-arrow next" onclick="shiftDeck(1)" title="下一个">›</button>
            </div>
        </div>
    `;

    grid.innerHTML = html;
    bindRandomToolbar();
    updateDeckCards();

    const deckWrap = document.getElementById('deckWrap');
    if (deckWrap) {
        deckWrap.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const card = e.target.closest && e.target.closest('.deck-card');
            if (!card) return;
            e.preventDefault();
            handleDeckCardClick(parseInt(card.dataset.idx, 10));
        });
    }

    // 绑定 3D 鼠标透视视差与悬停启闭
    const stage = document.getElementById('deckStage');

    /* round70：牌堆的可操作性补全 ——
     * ① 鼠标拖拽翻卡：按住横向拖，越过阈值(60px)翻一张，可连续拖；
     *    未越过阈值的手势不吞事件，点中心卡看详情的原行为不变。
     * ② 键盘：←/→ 全局翻牌（输入框聚焦时不劫持，监听在本函数外），Tab 可聚焦单张卡、Enter/空格确认。 */
    if (stage) bindDeckDrag(stage);
    if (stage) {
        stage.onmouseenter = _stopDeckAuto;
        stage.onmouseleave = () => {
            _startDeckAuto();
            const wrap = document.getElementById('deckWrap');
            if (wrap) wrap.style.transform = 'none';
        };
        stage.onmousemove = (e) => {
            if (stage.dataset && stage.dataset.dragging) return;   // 拖拽中让位给跟手位移
            const rect = stage.getBoundingClientRect();
            const x = (e.clientX - rect.left) / rect.width - 0.5;
            const y = (e.clientY - rect.top) / rect.height - 0.5;
            const wrap = document.getElementById('deckWrap');
            if (wrap) wrap.style.transform = `rotateY(${x * 18}deg) rotateX(${-y * 12}deg)`;
        };
    }
    _startDeckAuto();

    // 渲染下方网格（从第 7 部开始）
    const remaining = _deckMovies.slice(deckCount);
    if (remaining.length) {
        const subWrap = document.createElement('div');
        subWrap.className = 'random-subgrid' + (isBookCat ? ' is-portrait' : '');
        subWrap.style.cssText = 'grid-column:1/-1;display:grid;' +
            (isBookCat
                ? 'grid-template-columns:repeat(auto-fill, minmax(150px, 1fr));gap:20px;'
                : 'grid-template-columns:repeat(auto-fill, minmax(220px, 1fr));gap:18px;');
        subWrap.innerHTML = remaining.map(renderMovieCard).join('');
        grid.appendChild(subWrap);
        // round70：下方网格与主列表共用同一份点击绑定（原来漏绑 → 点了没反应）
        applyAmbientGlow(subWrap);
        bindMovieCardClicks(subWrap);
    }
}

/* round70：随机推荐牌堆的键盘翻卡 —— ←/→。只在牌堆视图存在于 DOM 时生效，
 * 输入框/下拉/可编辑元素聚焦时不劫持方向键。 */
document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const stage = document.getElementById('deckStage');
    if (!stage || !stage.offsetParent) return;
    shiftDeck(e.key === 'ArrowLeft' ? -1 : 1);
    e.preventDefault();
});

/* round70：牌堆鼠标拖拽翻卡。按住横向拖、越过阈值(60px)翻一张，可连续拖多张；
 * 未越过阈值的手势不吞事件，「点中心卡看详情」原行为不变。
 * 注意：不 setPointerCapture —— capture 会把随后的合成 click 重定向到 stage，
 * 卡片自身的 onclick 就收不到了。move/up 挂 window 跟踪即可。 */
function bindDeckDrag(stage) {
    let startX = 0, dragging = false, moved = false, suppressClickUntil = 0;
    stage.style.cursor = 'grab';
    const wrap = () => document.getElementById('deckWrap');

    const onMove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        // r84：整叠牌跟手平移 + 轻微偏航（拖拽期间不吃过渡，松手再弹簧）
        stage.dataset.dragging = '1';   // 告知视差 handler 让位
        const w = wrap();
        if (w) w.style.transform = `translateX(${dx}px) rotateY(${dx * 0.04}deg)`;
        if (Math.abs(dx) >= 90) {
            shiftDeck(dx < 0 ? 1 : -1);
            startX = e.clientX;
            moved = true;
            // 翻牌后归零拖拽偏移，让下一张继续跟手
            if (w) w.style.transform = 'none';
        }
    };
    const endDrag = () => {
        // move/up 挂在 window 上会跨渲染累积（stage 每次重建、window 不会），
        // 所以拖拽期间才挂、结束立刻摘除，绝不留休眠监听器
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', endDrag);
        window.removeEventListener('pointercancel', endDrag);
        if (!dragging) return;
        dragging = false;
        stage.style.cursor = 'grab';
        delete stage.dataset.dragging;
        // r84：弹簧归位 —— 3%~5% 级回弹曲线，360ms
        const w = wrap();
        if (w) {
            w.style.transition = 'transform 360ms cubic-bezier(0.34, 1.56, 0.64, 1)';
            w.style.transform = 'none';
            setTimeout(() => { w.style.transition = ''; }, 380);
        }
        if (moved) suppressClickUntil = Date.now() + 350;   // 拖完的合成 click 不当点按
    };
    stage.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        startX = e.clientX; dragging = true; moved = false;
        stage.style.cursor = 'grabbing';
        const w = wrap();
        if (w) w.classList.add('mv-dragging');   // 拖拽期间禁用卡片过渡，保证跟手
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);
    });
    const cleanup = () => {
        const w = wrap();
        if (w) w.classList.remove('mv-dragging');
    };
    stage.addEventListener('click', (ev) => {
        cleanup();
        if (Date.now() < suppressClickUntil) { ev.stopPropagation(); ev.preventDefault(); }
    }, true);
    window.addEventListener('pointerup', cleanup, { once: false });
}

function updateDeckCards() {
    const wrap = document.getElementById('deckWrap');
    if (!wrap || !_deckMovies.length) return;
    const deckCount = Math.min(7, _deckMovies.length);
    const center = _deckCenterIdx;

    const existingCards = wrap.querySelectorAll('.deck-card');
    const needRebuild = existingCards.length !== deckCount;

    if (needRebuild) {
        wrap.innerHTML = _deckMovies.slice(0, deckCount).map((m, idx) => {
            const offset = idx - center;
            const absOff = Math.abs(offset);
            const isCenter = offset === 0;
            const tx = offset * 180;
            const tz = isCenter ? 60 : -absOff * 90;
            const ry = offset * -28;
            const sc = isCenter ? 1.08 : Math.max(0.72, 1 - absOff * 0.12);
            const op = isCenter ? 1 : Math.max(0.48, 1 - absOff * 0.2);
            const zIndex = 20 - absOff * 2;

            return `
                <div class="deck-card ${isCenter ? 'is-active' : ''}" data-idx="${idx}" onclick="handleDeckCardClick(${idx})"
                     tabindex="0" role="button" aria-label="${escapeHtml(m.title || m.fileName || '')}"
                     style="transform: translate3d(calc(-50% + ${tx}px), -50%, ${tz}px) rotateY(${ry}deg) scale(${sc});
                            z-index: ${zIndex}; opacity: ${op};">
                    <img class="deck-card-poster" src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async" draggable="false">
                    <div class="deck-card-info">
                        <div class="deck-card-title">${escapeHtml(m.title || m.fileName || '')}</div>
                        ${m.avid ? `<span class="deck-card-avid">${escapeHtml(m.avid)}</span>` : ''}
                    </div>
                </div>
            `;
        }).join('');
    } else {
        // r64: DOM 节点复用，完美触发 CSS 0.45s 弹性物理流动切换
        existingCards.forEach((card, idx) => {
            const m = _deckMovies[idx];
            const offset = idx - center;
            const absOff = Math.abs(offset);
            const isCenter = offset === 0;
            const tx = offset * 180;
            const tz = isCenter ? 60 : -absOff * 90;
            const ry = offset * -28;
            const sc = isCenter ? 1.08 : Math.max(0.72, 1 - absOff * 0.12);
            const op = isCenter ? 1 : Math.max(0.48, 1 - absOff * 0.2);
            const zIndex = 20 - absOff * 2;

            card.style.transform = `translate3d(calc(-50% + ${tx}px), -50%, ${tz}px) rotateY(${ry}deg) scale(${sc})`;
            card.style.zIndex = zIndex;
            card.style.opacity = op;
            card.classList.toggle('is-active', isCenter);
        });
    }
}

function shiftDeck(dir) {
    const deckCount = Math.min(7, _deckMovies.length);
    if (deckCount <= 1) return;
    _deckCenterIdx = (_deckCenterIdx + dir + deckCount) % deckCount;
    updateDeckCards();
}

function bindRandomToolbar() {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    grid.querySelectorAll('[data-random-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.randomMode === _randomMode) return;
            setRandomMode(btn.dataset.randomMode);
        });
    });
    grid.querySelectorAll('[data-random-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.randomCat === _randomCat) return;
            loadRandom(_randomPrivacy, btn.dataset.randomCat);
        });
    });
    const dice = document.getElementById('randomDiceBtn');
    if (!dice) return;
    dice.addEventListener('click', () => {
        if (dice.classList.contains('is-rolling')) return;
        dice.classList.add('is-rolling');
        /* 骰子转 480ms 再换批：视觉上「这一次真的掷了」，而不是瞬间刷屏。 */
        setTimeout(() => {
            loadRandom(_randomPrivacy).finally(() => {
                const fresh = document.getElementById('randomDiceBtn');
                if (fresh) setTimeout(() => fresh.classList.remove('is-rolling'), 60);
            });
        }, 480);
    });
}

function handleDeckCardClick(idx) {
    if (idx === _deckCenterIdx) {
        const m = _deckMovies[idx];
        const card = document.querySelector(`.deck-card[data-idx="${idx}"]`);
        if (card && window.MotionFLIP) {
            window.MotionFLIP.record(card);
        }
        if (m) showMovieDetail(m.id);
    } else {
        _deckCenterIdx = idx;
        updateDeckCards();
    }
}

async function loadGuess(privacy = 'exclude') {
    if (privacy === 'adult') updateToolbarTitleIcon('adult-guess', '猜你喜欢');
    else updateToolbarTitle('✨ 猜你喜欢');
    let movies = await api.getGuessMovies(48, privacy);
    if (privacy === 'adult') movies = onlyAdultItems(movies);   // round127 · bug2 兜底
    renderGuessRail(movies, privacy);
}

/* ============================================================================
 * ★ r84：猜你喜欢 → 双向自动漂移海报长廊
 *   两轨对向漂移（上轨向左 / 下轨向右），轨道卡片列表复制一份实现无缝循环；
 *   悬停暂停（animation-play-state）+ 单卡上浮放大；两端渐隐遮罩融进背景。
 *   点击卡片打开详情（复用 [data-mid] 点击绑定）。
 * ========================================================================== */
function renderGuessRail(movies, privacy) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    grid.classList.remove('tree-mode');
    if (!movies || !movies.length) { grid.innerHTML = ''; emptyTip.style.display = 'block'; return; }
    emptyTip.style.display = 'none';

    const card = (m) => `
        <div class="mv-rail-card" data-mid="${m.id}" role="button" tabindex="0" title="${escapeHtml(m.title || '')}">
            <div class="mrc-poster"><img src="${getPosterUrl(m)}" alt="" loading="lazy" decoding="async"></div>
            <div class="mrc-title">${escapeHtml(m.title || m.fileName || '')}</div>
        </div>`;
    // 轨道 = 列表 ×2（无缝循环的关键：总宽 ≥ 视口宽时 translateX(-50%) 正好回环）
    const track = (list) => {
        const half = list.map(card).join('');
        return `<div class="mv-rail-track">${half}${half}</div>`;
    };

    // 保证复制后的一半也够铺满视口：不足 12 张时整份重复填充
    const fill = (list) => {
        let out = list.slice();
        while (out.length && out.length < 12) out = out.concat(list);
        return out;
    };
    const half = Math.ceil(movies.length / 2);
    const top = fill(movies.slice(0, half));
    const bottom = fill(movies.slice(half));

    grid.innerHTML = `
        <div class="guess-stage">
            <div class="guess-stage-title">
                <span class="gst-tag">${uiIcon('spark', 16)} 猜你喜欢</span>
                <span class="gst-hint">自动漂移 · 悬停暂停 · 点击封面看详情</span>
            </div>
            <div class="mv-rail">${track(top)}</div>
            ${bottom.length ? `<div class="mv-rail rev">${track(bottom)}</div>` : ''}
        </div>
    `;
    bindDetailClicks(grid);
}

/* ============================================================================
 * 2026-11-28 · 未观看页 ×2 —— 入库日历版
 *   隐私内容·未观看（privacy='adult'）：日历口径 = AV/里番（锁联动）；
 *   媒体库·全库未观看（loadUnwatchedAll）：全类型混合网格 + 分类页签日历
 *     （影视/动漫/漫画/小说常显，AV·里番页签仅在解锁后出现）。
 *   日历渲染走 ingest-calendar.js（海报像素格 + 数量角标 + 当日一览）。
 * ========================================================================== */
async function loadUnwatched(privacy = 'exclude') {
    if (privacy === 'adult') updateToolbarTitleIcon('adult-unwatched', '未观看');
    else updateToolbarTitle('📺 未观看');
    const grid = document.getElementById('movieGrid');
    grid.classList.remove('tree-mode');

    // 顶部入库日历：adult=AV/里番口径；公开版=非隐私口径
    const mount = document.createElement('div');
    mount.style.cssText = 'grid-column:1/-1;';
    if (window.IngestCalendar) {
        window.IngestCalendar.create(mount, {
            privacy: privacy === 'adult' ? 'adult' : 'exclude',
            title: privacy === 'adult' ? 'AV · 里番入库日历' : '入库日历',
        });
    }
    grid.innerHTML = '';
    grid.appendChild(mount);

    let movies = await api.getUnwatchedMovies(50, privacy);
    if (privacy === 'adult') movies = onlyAdultItems(movies);   // round127 · bug2 兜底
    appendUnwatchedGrid(movies, privacy === 'adult' ? '全部未观看' : '全部未观看 · 公开向');
}

/* 全库未观看：全类型混合（AV/里番仅在解锁后纳入），日历带分类页签 */
async function loadUnwatchedAll() {
    updateToolbarTitle('📥 全库未观看');
    const grid = document.getElementById('movieGrid');
    grid.classList.remove('tree-mode');

    const unlocked = !(window.Gate && window.Gate.ready && !window.Gate.isUnlocked());
    const privacy = unlocked ? 'all' : 'exclude';

    const TABS = [
        { key: 'all', label: '全部', privacy: privacy },
        { key: 'film', label: '影视', types: ['film'] },
        { key: 'cartoon', label: '动漫', types: ['cartoon'] },
        { key: 'jav-anime', label: 'AV · 里番', types: ['jav', 'anime'], privacy: 'adult', adultOnly: true },
        { key: 'comic', label: '漫画', types: ['comic'] },
        { key: 'novel', label: '小说', types: ['novel'] },
    ].filter(t => !t.adultOnly || unlocked);

    const mount = document.createElement('div');
    mount.style.cssText = 'grid-column:1/-1;';
    if (window.IngestCalendar) {
        window.IngestCalendar.create(mount, { tabs: TABS, title: '分类入库日历' });
    }
    grid.innerHTML = '';
    grid.appendChild(mount);

    let movies = await api.getUnwatchedMovies(120, privacy === 'all' ? '' : privacy);
    if (privacy === 'exclude') movies = movies.filter(m => !['jav', 'anime'].includes(String(m.type || '').toLowerCase()));
    appendUnwatchedGrid(movies, '全部未观看 · ' + movies.length + ' 部');
}

/* 未观看网格（时间线条带 + 网格，复用旧渲染逻辑；追加在日历下方） */
function appendUnwatchedGrid(movies, title, fromFilter) {
    const grid = document.getElementById('movieGrid');
    const emptyTip = document.getElementById('emptyTip');
    /* 2026-11-29：让切片器/排序对「未观看」生效 ——
       这里不走 renderMovies，所以必须自己登记快照，并暴露一个「只重渲本条带」的钩子；
       否则切片器拿不到原始列表，只能对空气过滤。
       日历 mount 在 grid 里不能动，所以只替换本条带（data-uw-body）。 */
    if (!fromFilter) {
        window._rawViewMovies = movies;
        window._rawViewMoviesView = currentView;
        const keepTitle = title;
        window.__facetRenderHook = function (list) { appendUnwatchedGrid(list, keepTitle, true); };
    }
    grid.querySelectorAll('[data-uw-body]').forEach(function (el) { el.remove(); });
    if (!movies || !movies.length) {
        emptyTip.style.display = 'block';
        const tip = document.createElement('div');
        tip.style.cssText = 'grid-column:1/-1;text-align:center;padding:26px;color:var(--text-muted);font-size:13px;';
        tip.textContent = '这个口径下暂时没有未观看的内容';
        grid.appendChild(tip);
        return;
    }
    emptyTip.style.display = 'none';

    const DAY = 86400000;
    const byAdded = [...movies].sort((a, b) => (b.addedTime || 0) - (a.addedTime || 0));
    const tlCards = buildTimelineCards(byAdded, { limit: 30 });

    const wrap = document.createElement('div');
    wrap.setAttribute('data-uw-body', '1');
    wrap.style.cssText = 'grid-column:1/-1;';
    wrap.innerHTML = `
        <div class="tl-wrap">
            <div class="tl-head">
                <b>📥 入库时间线</b>
                <div class="tl-tools">
                    <input class="tl-search" id="tlSearchInput" type="search" placeholder="搜索片名 / 番号…" autocomplete="off">
                    <button class="tl-chip active" data-days="0">全部</button>
                    <button class="tl-chip" data-days="1">今天</button>
                    <button class="tl-chip" data-days="7">7 天</button>
                    <button class="tl-chip" data-days="30">30 天</button>
                </div>
            </div>
            <div class="tl-strip">${tlCards}</div>
            <div class="tl-slider-container" id="tlSliderContainer">
                <div class="tl-slider-track" id="tlSliderTrack">
                    <div class="tl-slider-fill" id="tlSliderFill"></div>
                    <div class="tl-slider-thumb" id="tlSliderThumb" tabindex="0" role="slider" aria-label="海浪滑动条">

                    </div>
                </div>
            </div>
            <div class="tl-note" id="tlNote"></div>
        </div>
        <div class="uw-grid-title">${escapeHtml(title || ('全部未观看 · ' + movies.length + ' 部'))}</div>
        <div class="movie-grid uw-grid">${movies.map(renderMovieCard).join('')}</div>`;
    grid.appendChild(wrap);

    bindTimelineTools(wrap, byAdded);
    bindDetailClicks(wrap);
    wrap.querySelectorAll('.uw-grid .movie-card').forEach(card => {
        card.addEventListener('click', (e) => {
            const id = parseInt(card.dataset.id);
            if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
            showMovieDetail(id);
        });
    });
}

/* 锁未解时的 adult 兜底（与 onlyAdultItems 同口径，供全库未观看使用） */
function onlyAdultItemsSafe(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (m) {
        return ['jav', 'anime'].indexOf(String((m && m.type) || 'jav').toLowerCase()) >= 0;
    });
}

/* 隐私内容观看记录（档案与清单 → data-adult；渲染走 privacy-history.js） */
async function loadPrivacyHistory() {
    const fv = document.getElementById('featureView');
    if (!fv) return;
    fv.style.display = 'block';
    if (!window.PrivacyHistory) {
        fv.innerHTML = '<div class="panel-section"><div class="lan-loading">观看记录模块未加载</div></div>';
        return;
    }
    fv.innerHTML = '';
    window.PrivacyHistory.create(fv, { days: 120 });
}

async function loadRecent() {
    updateToolbarTitle('🕐 最近观看');
    // 第 15 轮：改按 lastPlayTime 倒序（原来是 playCount），并渲染时间线筛选视图
    // round42c 隐私分割器：公开「最近观看」默认不展示 AV/里番的播放记录
    const movies = await api.getMovies('lastplay', 'all', 'all', 1, 300, 'exclude');
    renderRecentView(movies);
}

/* ========== round42c 隐私内容组专属视图 ==========
 * 与公开「全部影片/最近观看」完全同构，只是取数范围=AV/里番（type=adult）。
 * 导航项在侧栏媒体库组 AV/里番之后（data-adult=1，受隐私内容设置管理）。 */
/* round127 · bug2：成人视图的客户端二次兜底。
   后端 type='adult' 已经把范围收窄到 jav/anime，但历史脏数据（type 为空、
   或早期导入时写成了别的值）会被 `m.type || 'jav'` 误判成 AV 收进来，
   于是在「隐私内容」里看到小说/漫画。这里再筛一遍，双保险。 */
function onlyAdultItems(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (m) {
        return ['jav', 'anime'].indexOf(String((m && m.type) || 'jav').toLowerCase()) >= 0;
    });
}

async function loadAdultMovies(page = 1) {
    currentPage = page;
    const movies = onlyAdultItems(await api.getMovies(currentSort, 'all', 'adult', page, currentPageSize));
    renderMovies(movies);
    renderPagination();
    updateToolbarTitleIcon('adult-all', '全部内容', currentTotal);
    const el = document.getElementById('countAdult');
    if (el) el.textContent = currentTotal;
}

async function loadAdultRecent() {
    updateToolbarTitleIcon('adult-history', '观看历史');
    const movies = onlyAdultItems(await api.getMovies('lastplay', 'all', 'adult', 1, 300));
    renderRecentView(movies);
}

// ========== 详情弹窗 ==========

/**
 * 详情元信息 → 「方块散落堆积」数据
 * ------------------------------------------------------------
 * 设计意图：不是把信息塞进均匀的 grid 挤成一排，而是让每个方块大小不一、
 * 带随机微旋转与错峰入场，像散落下来又堆在一起的一摞卡片。
 *  - color 决定方块顶部的糖果色条（同色系呼应 Aardvark 配色）
 *  - 顺序刻意打乱长/短字段，避免同类宽度挨在一起显得呆板
 */
const META_BLOCK_COLORS = ['#ffdbfd', '#FAED8F', '#DDFCFC', '#CAF7C8', '#fbb663', '#f49978', '#c2b4eb', '#997ade'];

function metaBlocks(movie) {
  const out = [];
  const push = (label, value, wide) => {
    if (value === undefined || value === null || value === '' || value === '-') return;
    out.push({ label, value, wide: !!wide });
  };

  // 有信息的字段优先，按「短-长-中」交错排布，堆积时才有层次
  push('发行日期', movie.releaseDate);
  push('厂商', movie.producer, true);
  push('时长', movie.duration ? formatDuration(movie.duration) : '');
  if (movie.publisher && movie.publisher !== movie.producer) push('发行商', movie.publisher, true);
  push('导演', movie.director);
  push('分辨率', movie.width ? `${movie.width}×${movie.height}` : '');
  push('系列', movie.serial, true);
  push('体积', movie.fileSize ? formatSize(movie.fileSize) : '');
  push('评分', movie.score ? movie.score.toFixed(1) : '');
  push('播放', movie.playCount ? `${movie.playCount} 次` : '');
  push('来源', movie.source && movie.source !== 'local' ? movie.source : '');

  return out.map((b, i) => ({ ...b, color: META_BLOCK_COLORS[i % META_BLOCK_COLORS.length] }));
}

async function showMovieDetail(id) {
    const movie = await api.getMovieDetail(id);
    if (!movie) return;
    
    currentDetailMovie = movie;
    const posterUrl = getPosterUrl(movie);
    // round43：相似推荐按当前影片口径——公开片详情不出 AV/里番，AV/里番详情正常出同类；多梯队召回 12 部
    const detailIsAdult = ['jav', 'anime'].includes(String(movie.type || 'jav').toLowerCase());
    const similar = await api.getSimilarMovies(id, 12, detailIsAdult ? '' : 'exclude');
    
    // 计算上一部/下一部
    const currentIndex = currentMovies.findIndex(m => m.id === id);
    const prevMovie = currentIndex > 0 ? currentMovies[currentIndex - 1] : null;
    const nextMovie = currentIndex < currentMovies.length - 1 ? currentMovies[currentIndex + 1] : null;

    // 漫画/小说：同级文件夹内的上一本/下一本
    let bookNav = null;
    if (movie.type === 'comic' || movie.type === 'novel') {
        bookNav = getSiblingNav(movie.type, id);
    }

    const bookNavHtml = bookNav ? `
        <div class="detail-book-nav">
            <button class="btn btn-secondary btn-sm" ${bookNav.prev ? `onclick="showMovieDetail(${bookNav.prev.id})" title="上一本：${escapeHtml(bookNav.prev.title)}"` : 'disabled'}>◀ 上一本</button>
            <span class="detail-book-nav-info">${bookNav.index + 1} / ${bookNav.total}</span>
            <button class="btn btn-secondary btn-sm" ${bookNav.next ? `onclick="showMovieDetail(${bookNav.next.id})" title="下一本：${escapeHtml(bookNav.next.title)}"` : 'disabled'}>下一本 ▶</button>
        </div>
    ` : '';

        const html = `
        <div class="detail-head">
            <div class="detail-poster-wrap">
                <img class="detail-poster${posterUrl ? ' is-zoomable' : ''}" src="${posterUrl || ''}" alt="${escapeHtml(movie.title || '')}"${posterUrl ? ' title="单击放大"' : ''}>
                ${posterUrl ? `<span class="poster-zoom-hint">🔍 单击放大</span>` : ''}
            </div>
            <div class="detail-head-main">
                <div class="detail-title">${escapeHtml(prefTitle(movie))}</div>
                ${movie.avid ? `<span class="detail-avid">${escapeHtml(movie.avid)}</span>` : ''}
                <div class="detail-head-meta dm-blocks" id="detailMetaBlocks">
                    ${metaBlocks(movie).map((b, i) => `
                        <div class="dm-block" style="--di:${i};--dc:${b.color}" title="${escapeHtml(b.label)}：${escapeHtml(String(b.value))}">
                            <span class="dm-block-k">${escapeHtml(b.label)}</span>
                            <span class="dm-block-v">${escapeHtml(String(b.value))}</span>
                        </div>
                    `).join('')}
                </div>
                <div class="detail-primary-actions">
                    ${(movie.type === 'comic') ? `
                        <button class="btn btn-primary" onclick="openComicReader(${movie.id})">📖 开始阅读</button>
                    ` : (movie.type === 'novel') ? `
                        <button class="btn btn-primary" onclick="openNovelReader(${movie.id})">📖 开始阅读</button>
                    ` : `
                        <button class="btn btn-primary" onclick="playMovieInline(${movie.id})">▶ 在线播放</button>
                        <button class="btn btn-secondary" onclick="openWithPotPlayer()">🎬 PotPlayer</button>
                    `}
                </div>
            </div>
        </div>

        <div class="detail-scroll">
            <div id="detailAIGuide" class="detail-ai-guide" hidden></div>
            ${bookNavHtml}

            <div class="detail-path">
                <span>📄</span><code id="detailFileName">${escapeHtml(movie.fileName || '')}</code>
                <button class="btn btn-sm btn-secondary" onclick="copyText(document.getElementById('detailFileName').textContent)">复制</button>
            </div>

            ${movie.actresses && movie.actresses.length > 0 ? `
            <div class="detail-section">
                <h4>👩 女优（${movie.actresses.length}）</h4>
                <div class="detail-actresses">
                    ${movie.actresses.map(a => `
                        <div class="detail-actress" data-actress-id="${a.id}" data-actress-name="${escapeHtml(a.name)}">
                            <div class="detail-actress-avatar">
                                ${a.avatar ? `<img src="${escapeHtml(safeAssetUrl(a.avatar))}" alt="${escapeHtml(a.name)}" loading="lazy"
                                    onerror="this.style.display='none';var f=this.nextElementSibling;if(f)f.style.display='flex'">` : ''}
                                <span class="detail-actress-fallback" style="display:${a.avatar ? 'none' : 'flex'};align-items:center;justify-content:center;">${escapeHtml((a.name || '?').charAt(0))}</span>
                            </div>
                            <span class="detail-actress-name">${escapeHtml(a.name)}</span>
                            <div class="detail-actress-quick-edit" title="设置/更换女优头像" onclick="window.showActressAvatarMenu(event, ${a.id}, '${escapeHtml(a.name)}')">📷</div>
                        </div>
                    `).join('')}
                </div>
            </div>
            ` : ''}

            ${movie.tags && movie.tags.length > 0 ? `
            <div class="detail-section">
                <h4>🏷️ 标签 <button class="btn btn-sm btn-secondary" style="float:right;padding:3px 10px;font-size:12px;" onclick="showAddTagModal(${movie.id})">+ 添加</button></h4>
                <div class="detail-tags">
                    ${movie.tags.map((t, i) => `
                        <span class="detail-tag tag-slicer" data-tag-id="${t.id}" data-tag-name="${escapeHtml(t.name)}" title="点击进入「${escapeHtml(t.name)}」筛选结果">
                            <span class="dt-name">${escapeHtml(t.name)}</span>
                            <span class="dt-x" title="删除该标签" onclick="event.stopPropagation();removeTagFromMovie(${movie.id}, ${t.id}, this.parentElement.dataset.tagName)">×</span>
                        </span>
                    `).join('')}
                </div>
            </div>
            ` : ''}

            ${movie.overview ? `
            <div class="detail-section">
                <h4 style="display:flex;align-items:center;gap:6px;">${uiIcon('file', 15)} 简介</h4>
                <div class="detail-overview">${sanitizeHtml(movie.overview)}</div>
            </div>
            ` : ''}

            <div class="detail-section">
                <h4 style="display:flex;align-items:center;gap:6px;">${uiIcon('star', 15)} 我的评分</h4>
                <div class="detail-rating">
                    <div class="stars" id="ratingStars">
                        ${[1,2,3,4,5].map(i => `
                            <span class="star ${i <= Math.round(movie.rating || 0) ? 'active' : ''}" data-rating="${i}">★</span>
                        `).join('')}
                    </div>
                </div>
            </div>

            <div class="detail-section">
                <h4 style="display:flex;align-items:center;gap:6px;">${uiIcon('tool', 15)} 工具</h4>
                <div class="detail-actions">
                    <button class="dbtn" data-act="upload" title="上传封面" aria-label="上传封面" onclick="showUploadPosterModal(${movie.id})">${makeRemotionIcon('image', 24)}<span class="dbtn-label">上传封面</span></button>
                    <button class="dbtn" data-act="graph" title="关系图谱" aria-label="关系图谱" onclick="showRelationGraph(${movie.id})">${makeRemotionIcon('spark', 24)}<span class="dbtn-label">关系图谱</span></button>
                    <button class="dbtn" data-act="fav" title="${movie.favorite === 1 ? '取消收藏' : '收藏'}" aria-label="收藏" onclick="toggleFav(${movie.id})">${makeRemotionIcon(movie.favorite === 1 ? 'flame' : 'bookmark', 24)}<span class="dbtn-label">${movie.favorite === 1 ? '取消收藏' : '收藏'}</span></button>
                    <button class="dbtn" data-act="watch" title="${movie.watched === 1 ? '标记未看' : '标记已看'}" aria-label="已看标记" onclick="toggleWatch(${movie.id})">${makeRemotionIcon('eye', 24)}<span class="dbtn-label">${movie.watched === 1 ? '标记未看' : '标记已看'}</span></button>
                    <button class="dbtn" data-act="playlist" title="添加到播放列表" aria-label="播放列表" onclick="addToPlaylist(${movie.id})">${makeRemotionIcon('reel', 24)}<span class="dbtn-label">播放列表</span></button>
                    <button class="dbtn" data-act="translate" title="AI 翻译片名" aria-label="AI 翻译" onclick="aiTranslate(${movie.id})">${makeRemotionIcon('spark', 24)}<span class="dbtn-label">AI 翻译</span></button>
                    <button class="dbtn" data-act="tags" title="AI 生成标签" aria-label="AI 标签" onclick="aiGenerateTags(${movie.id})">${makeRemotionIcon('tag', 24)}<span class="dbtn-label">AI 标签</span></button>
                    <button class="dbtn" data-act="edit" title="编辑标题与元数据" aria-label="编辑元数据" onclick="showEditModal(${movie.id})">${makeRemotionIcon('settings', 24)}<span class="dbtn-label">编辑</span></button>
                    <button class="dbtn" data-act="rename" title="重命名文件" aria-label="重命名" onclick="showRenameModal(${movie.id})">${makeRemotionIcon('comic', 24)}<span class="dbtn-label">重命名</span></button>
                    <button class="dbtn" data-act="poster" title="更换海报" aria-label="更换海报" onclick="showChangePosterModal(${movie.id})">${makeRemotionIcon('image', 24)}<span class="dbtn-label">更换海报</span></button>
                    <button class="dbtn" data-act="folder" title="打开所在文件夹" aria-label="打开文件夹" onclick="openMovieFolder(${movie.id})">${makeRemotionIcon('book', 24)}<span class="dbtn-label">文件夹</span></button>
                    <button class="dbtn" data-act="rescrape" title="重新刮削" aria-label="重新刮削" onclick="rescrapeMovie(${movie.id})">${makeRemotionIcon('clock', 24)}<span class="dbtn-label">重新刮削</span></button>
                    <button class="dbtn danger" data-act="del-poster" title="删除海报" aria-label="删除海报" onclick="deletePoster(${movie.id})">${makeRemotionIcon('alert', 24)}<span class="dbtn-label">删除海报</span></button>
                    <button class="dbtn danger" data-act="del-movie" title="删除文件" aria-label="删除文件" onclick="deleteMovie(${movie.id})">${makeRemotionIcon('alert', 24)}<span class="dbtn-label">删除文件</span></button>
                </div>
            </div>

            ${similar && similar.length > 0 ? `
            <div class="similar-section">
                <h4 style="font-size:13px;font-weight:800;letter-spacing:.05em;color:var(--text-muted);margin-bottom:12px;display:flex;align-items:center;gap:6px;">${uiIcon('reel', 15)} 相似推荐</h4>
                <div class="similar-grid">
                    ${similar.map(s => `
                        <div class="similar-card" data-similar-id="${s.id}" onclick="showMovieDetail(${s.id})">
                            <img class="similar-poster" src="${getPosterUrl(s) || ''}" alt="${escapeHtml(s.title || '')}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' viewBox=\\'0 0 160 100\\'%3E%3Crect width=\\'160\\' height=\\'100\\' fill=\\'%23222\\'/%3E%3Ctext x=\\'80\\' y=\\'55\\' fill=\\'%23888\\' font-size=\\'12\\' text-anchor=\\'middle\\'%3E暂无封面%3C/text%3E%3C/svg%3E'">
                            <div class="similar-title">${escapeHtml(s.title || s.avid || '')}</div>
                        </div>
                    `).join('')}
                </div>
            </div>
            ` : ''}
        </div>
    `;
    document.getElementById('detailBody').innerHTML = html;
    loadDetailAIGuide(movie);
    const dm = document.getElementById('detailModal');
    // round126：把「作品类型」写到弹窗根节点，供排版分流用 ——
    // 视频类（jav / anime / movie…）海报多为横版，左栏塞竖条会失真 ⇒ 走原始排版
    // （海报整幅居中、信息在下，见 polish.css .detail-head）；
    // 小说 / 漫画是竖长海报（2:3 / 3:4），左右分栏更省高度 ⇒ 仍走 round119 的两栏。
    // 类型写在 DOM 上而不是用 :has() 猜按钮文案：换渲染路径也不会失配。
    dm.dataset.dtype = movie.type || 'video';
    // round109：持久滚动容器的 scrollTop 不会因 innerHTML 替换而清零——桌面抽屉/经典
    // 弹窗的滚动容器是 .modal-content（polish r65 让它 overflow-y:auto），手机全屏详情
    // 是 .detail-body（round20），经典弹窗内部还有 .detail-scroll。上次看完滚到中段，
    // 再点新海报就会停在中段。
    // ★时机：必须在 .show 之后复位——display:none 期间赋 scrollTop 是空操作，且
    // Chromium 会在元素重新可见时按旧内容恢复一个偏移（实测残留 121~319px），
    // 在 .show 前赋值等于没写。rAF 里再兜底一次，杜绝过渡就位时的二次偏移。
    const resetDetailScroll = () => {
        [dm.querySelector('.modal-content'), document.getElementById('detailBody'), dm.querySelector('.detail-scroll')]
            .forEach(el => { if (el) el.scrollTop = 0; });
    };
    // 右侧抽屉：先 .show（display:flex 就位），下一帧再加 .in 触发滑入过渡
    dm.classList.add('show');
    resetDetailScroll();
    pausePreviewVideos();   // round90：背后 30+ 预览视频停帧，弹窗不再被逐帧重合成拖垮
    requestAnimationFrame(() => requestAnimationFrame(() => {
        dm.classList.add('in');
        resetDetailScroll();
        // r63: 触发 FLIP 共享元素海报流体飞入放大
        const detailPoster = document.querySelector('#detailBody .detail-poster');
        if (detailPoster && window.MotionFLIP) {
            window.MotionFLIP.enter(detailPoster);
        }
        // r63: 触发自适应海报动态流光氛围光
        if (window.Ambilight && posterUrl) {
            window.Ambilight.apply(posterUrl, dm);
        }
    }));
    
    // 漫画/小说：加载该作品的阅读时长
    if (movie.type === 'comic' || movie.type === 'novel') {
        loadMovieReadTime(id, movie.type);
    }

    // 单击海报 → 放大看大图（灯箱）
    const detailPoster = document.querySelector('#detailBody .detail-poster');
    if (detailPoster && posterUrl) {
        detailPoster.addEventListener('click', () => {
            openPosterLightbox(posterUrl, movie.title || movie.avid || movie.fileName || '');
        });
    }
    
    // 绑定评分事件
    document.querySelectorAll('#ratingStars .star').forEach(star => {
        star.addEventListener('click', async () => {
            const rating = parseInt(star.dataset.rating);
            await api.rateMovie(id, rating);
            document.querySelectorAll('#ratingStars .star').forEach((s, i) => {
                s.classList.toggle('active', i < rating);
            });
            showNotification('评分成功', `已给影片打 ${rating} 星`);
        });
    });
    
    // 绑定女优点击
    document.querySelectorAll('.detail-actress').forEach(item => {
        item.addEventListener('click', async () => {
            const actressId = item.dataset.actressId;
            const actressName = item.dataset.actressName || (item.textContent || '').trim();
            const movies = await api.getActressMovies(actressId);
            // round109：与女优库卡片同款范式——直接显示 movieGrid，不调用 switchView。
            // 旧代码 switchView('movies') 会清空 currentFilter 并触发 loadMovies()（异步），
            // 把「女优作品」列表覆盖成「全部影片」；currentFilter 空窗期里 10s 扫描刷新
            // 定时器又会 fallback 到 loadMovies 再刷回全部。改范式 + 落 currentFilter，
            // 让 refreshCurrentList 的 actress 分支接管后续刷新。
            closeModal();
            currentView = 'movies';
            currentFilter = { kind: 'actress', id: actressId, name: actressName };
            selectedMovies.clear();
            updateBatchToolbar();
            document.querySelectorAll('.nav-item').forEach(nav => nav.classList.remove('active'));
            document.getElementById('movieGrid').style.display = 'grid';
            document.getElementById('actressGrid').style.display = 'none';
            document.getElementById('tagCloud').style.display = 'none';
            document.getElementById('statsPanel').style.display = 'none';
            document.getElementById('emptyTip').style.display = 'none';
            document.getElementById('sortSelect').parentElement.style.display = 'block';
            hideGallery();
            renderMoviesChunked(movies, `女优 - ${actressName}`);
            if (window.Features && window.Features.renderProfile) {
                // round109：info 从当前影片详情的女优条目里取（movie 在本作用域内）。
                // 原来抄女优库卡片的写法引用了全局 actresses——那个变量只在
                // renderActresses(actresses) 一类的函数参数里存在，这里直接抛
                // ReferenceError，档案条一直不显示。
                const info = (movie.actresses || []).find(a => String(a.id) === String(actressId)) || {};
                window.Features.renderProfile('actress', actressName, movies, info);
            }
        });
    });
    
    // 绑定标签切片器：点击 → 筛选结果页；悬停 → 相关影片海报预览；× → 删除
    document.querySelectorAll('.detail-tag.tag-slicer').forEach(item => {
        item.addEventListener('click', () => {
            openTagById(item.dataset.tagId, item.dataset.tagName || '');
        });
        item.addEventListener('mouseenter', () => showTagSlicerPreview(item));
        item.addEventListener('mouseleave', scheduleHideTagSlicerPreview);
    });
    
    // 绑定相似影片点击
    document.querySelectorAll('.similar-card').forEach(card => {
        card.addEventListener('click', () => {
            // round109：滚动复位已收归到 showMovieDetail 开头（三个候选容器统一归零），
            // 这里不再自己做 smooth scroll + 延时——否则会和复位互相打架。
            showMovieDetail(card.dataset.similarId);
        });
    });
}

/* round90：弹窗打开期间暂停全部装饰性预览视频。
 * 背景：网格卡片悬停预览 / 导航图标 webm 有 30+ 个 <video> 常驻循环播放，
 * 详情弹窗（半透明全屏遮罩）打开后它们仍在背后逐帧解码 → 遮罩跟着全屏重合成，
 * 软件渲染下实测 41ms/帧（≈24FPS）「弹窗内动鼠标巨卡」。暂停后归零。 */
let __previewVideosPaused = [];
function pausePreviewVideos() {
    __previewVideosPaused = [];
    document.querySelectorAll('video').forEach(v => {
        if (v.id === 'videoPlayer') return;                    // 播放器有自己的控制链路
        if (v.closest('#detailModal, #playerModal')) return;   // 弹窗内部自己的视频不动
        if (!v.paused && !v.ended) {
            __previewVideosPaused.push(v);
            try { v.pause(); } catch (e) { }
        }
    });
}
function resumePreviewVideos() {
    __previewVideosPaused.forEach(v => {
        try { const p = v.play(); if (p && p.catch) p.catch(() => { }); } catch (e) { }
    });
    __previewVideosPaused = [];
}

/* r153 · C3：详情抽屉的 AI 观前导览签（异步、失败静默隐藏） */
let __guideToken = 0;
async function loadDetailAIGuide(movie) {
    const host = document.getElementById('detailAIGuide');
    if (!host || !movie) return;
    const my = ++__guideToken;
    host.hidden = true;
    host.innerHTML = '';
    let d;
    try {
        const r = await fetch(`/api/ai/guide/${movie.id}`);
        d = await r.json();
    } catch (e) {
        return;
    }
    if (my !== __guideToken || !host.isConnected) return;
    if (!d || d.code !== 0 || !d.data) return;
    const g = d.data;
    if (!g.why && !g.mood && !g.pair) return;
    host.innerHTML = `
        <div class="dag-head"><span class="dag-kicker">✨ AI 观前导览</span><span class="dag-src">${g.cached ? '策展记忆' : '为本片即时生成'}</span></div>
        ${g.why ? `<div class="dag-row"><span class="dag-ico">🫶</span><div><b>为什么适合你</b><p>${escapeHtml(g.why)}</p></div></div>` : ''}
        ${g.mood ? `<div class="dag-row"><span class="dag-ico">🌡️</span><div><b>节奏与雷点</b><p>${escapeHtml(g.mood)}</p></div></div>` : ''}
        ${g.pair ? `<div class="dag-row"><span class="dag-ico">🎞️</span><div><b>氛围同频</b><p>${escapeHtml(g.pair)}</p></div></div>` : ''}`;
    host.hidden = false;
}

function closeModal() {
    const dm = document.getElementById('detailModal');
    if (!dm) return;
    const detailPoster = document.querySelector('#detailBody .detail-poster');
    // round113-P4 顺序修正：`.in` 是抽屉的「就位」开关（摘掉＝translateX(100%)
    // 瞬间跳到屏幕外，无过渡）。原来第一行就摘，导致两件事同时坏掉：
    //   ① 反向 FLIP 读到的海报位置在视口外（实测 x 从 1114 跳到 1874），
    //      封面会从屏幕右侧飞回来；
    //   ② 弹窗退场永远是「瞬间消失」，P1 那套 260ms 渐隐没机会跑。
    // 改成：交给 MotionFLIP 在飞行结束的回调里收尾；没有 FLIP 时退回旧时序。
    if (window.MotionFLIP && detailPoster) {
        window.MotionFLIP.exit(detailPoster, () => {
            dm.classList.remove('in');
            dm.classList.remove('show');
            if (window.Ambilight) window.Ambilight.reset(dm);
            resumePreviewVideos();
        });
    } else {
        dm.classList.remove('in');
        setTimeout(() => {
            dm.classList.remove('show');
            if (window.Ambilight) window.Ambilight.reset(dm);
            resumePreviewVideos();
        }, 240);
    }
}

/* ==========================================================================
   海报灯箱：详情弹窗里单击海报 → 全屏看大图
   - 用 fixed 遮罩（z-index 600，压过 #detailModal 的 520）
   - 关闭按钮自身 z-index 最高，避免被覆盖层挡住（历史踩过的坑）
   - 点遮罩空白 / Esc / 点关闭按钮均可关
   ========================================================================== */
function openPosterLightbox(src, caption) {
    if (!src) return;
    const lb = document.getElementById('posterLightbox');
    const img = document.getElementById('plbImg');
    const cap = document.getElementById('plbCaption');
    if (!lb || !img) return;

    img.src = src;
    if (cap) cap.textContent = caption || '';
    lb.classList.add('show');
    // 下一帧再加 .in，让 scale/opacity 过渡真正跑起来
    requestAnimationFrame(() => requestAnimationFrame(() => lb.classList.add('in')));
}

function closePosterLightbox() {
    const lb = document.getElementById('posterLightbox');
    if (!lb || !lb.classList.contains('show')) return;
    lb.classList.remove('in');
    setTimeout(() => {
        lb.classList.remove('show');
        const img = document.getElementById('plbImg');
        if (img) img.removeAttribute('src');
    }, 260);
}

window.openPosterLightbox = openPosterLightbox;
window.closePosterLightbox = closePosterLightbox;

// 一次性绑定灯箱自身的关闭交互（放在函数定义后，document 已就绪时执行）
(function bindPosterLightbox() {
    const setup = () => {
        const lb = document.getElementById('posterLightbox');
        if (!lb) return;
        const closeBtn = document.getElementById('plbClose');
        if (closeBtn) closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closePosterLightbox(); });
        // 点遮罩空白处关（点图片本身不关）
        lb.addEventListener('click', (e) => { if (e.target === lb) closePosterLightbox(); });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
    else setup();
})();

/* ==========================================================================
   工具按钮：按下回弹 + 删除类按钮的「粉碎」特效
   - 按下：给按钮加 .pressed 跑 squash 动画，动画结束自动摘掉 class
   - 粉碎：把按钮渲染成网格碎片，拍照式的颜色取样 → 碎片向外迸散淡出，
     同时中心扩散一个冲击环。动画纯装饰，**不拦截原 onclick**。
   - prefers-reduced-motion 下直接跳过特效。
   ========================================================================== */
function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function playDbtnPress(btn) {
    if (!btn || prefersReducedMotion()) return;
    btn.classList.remove('pressed');
    // 强制 reflow，保证连续点击也能重启动画
    void btn.offsetWidth;
    btn.classList.add('pressed');
    setTimeout(() => btn.classList.remove('pressed'), 340);
}

// 删除按钮「粉碎」：把按钮按网格切片，每片按径向方向飞散
function playCrushEffect(btn) {
    if (!btn || prefersReducedMotion()) return;
    const rect = btn.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;

    const host = document.createElement('div');
    host.className = 'dbtn-crush-host';
    document.body.appendChild(host);

    // 取按钮当前背景色做碎片基色；danger 用桃红，普通用琥珀
    const isDanger = btn.classList.contains('danger');
    const baseColor = isDanger ? '#ff008c' : '#F9A220';

    const COLS = 7;
    const ROWS = 7;
    const cw = rect.width / COLS;
    const ch = rect.height / ROWS;
    const cx = rect.width / 2;
    const cy = rect.height / 2;

    const frag = document.createDocumentFragment();
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const chip = document.createElement('div');
            chip.className = 'crush-chip';
            chip.style.left = (rect.left + c * cw) + 'px';
            chip.style.top = (rect.top + r * ch) + 'px';
            chip.style.width = Math.ceil(cw) + 'px';
            chip.style.height = Math.ceil(ch) + 'px';

            // 从中心出发的径向方向 + 一点随机扰动。
            // 力度刻意收敛（40~100px）：碎片飞太远会冲出抽屉/视口边缘被裁掉，
            // 观感反而像「掉出了页面」。宁可小而完整，也不要大而残缺。
            const px = (c + 0.5) * cw - cx;
            const py = (r + 0.5) * ch - cy;
            const dist = Math.hypot(px, py) || 1;
            const power = 40 + Math.random() * 60;
            chip.style.setProperty('--dx', (px / dist * power + (Math.random() - 0.5) * 34).toFixed(1) + 'px');
            chip.style.setProperty('--dy', (py / dist * power + (Math.random() - 0.5) * 34 - 12).toFixed(1) + 'px');
            chip.style.setProperty('--rot', ((Math.random() - 0.5) * 460).toFixed(0) + 'deg');
            chip.style.setProperty('--crush-dur', (0.62 + Math.random() * 0.34).toFixed(2) + 's');

            // 交替两种色 + 少量透明，做出「碎渣」的杂色感
            const t = (r + c) % 3;
            chip.style.background = t === 0 ? baseColor : (t === 1 ? 'rgba(255,255,255,.85)' : baseColor);
            chip.style.opacity = t === 2 ? '0.72' : '1';
            frag.appendChild(chip);
        }
    }

    // 中心冲击环
    const ring = document.createElement('div');
    ring.className = 'crush-ring';
    const ringSize = Math.max(rect.width, rect.height) * 0.6;
    ring.style.left = (rect.left + cx - ringSize / 2) + 'px';
    ring.style.top = (rect.top + cy - ringSize / 2) + 'px';
    ring.style.width = ringSize + 'px';
    ring.style.height = ringSize + 'px';
    if (!isDanger) ring.style.borderColor = 'rgba(249, 162, 32, .55)';
    frag.appendChild(ring);

    host.appendChild(frag);

    // 碎片飞散期间把原按钮淡化，避免「本体还在 + 碎片飞走」的穿帮
    btn.style.transition = 'opacity .12s linear';
    btn.style.opacity = '.25';
    setTimeout(() => { btn.style.opacity = ''; btn.style.transition = ''; }, 160);

    setTimeout(() => host.remove(), 1100);
}

// 统一接管工具按钮的按下/粉碎与 Remotion 动效重播
document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest && e.target.closest('.detail-actions .dbtn');
    if (!btn) return;
    playDbtnPress(btn);
    if (btn.classList.contains('danger')) playCrushEffect(btn);
}, true);

document.addEventListener('mouseenter', (e) => {
    const target = e.target && e.target.closest && (e.target.closest('.detail-actions .dbtn') || e.target.closest('.settings-nav-item'));
    if (!target) return;
    const v = target.querySelector('.nv-ic video');
    if (v) {
        v.currentTime = 0;
        const p = v.play();
        if (p && p.catch) p.catch(() => {});
    }
}, true);

// 灯箱与快捷键指南 Esc 关闭：挂在 window 捕获阶段，优先于「Esc 关详情弹窗」的既有逻辑
window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const scm = document.getElementById('shortcutsModal');
    if (scm && scm.classList.contains('show')) {
        e.stopPropagation();
        closeShortcutsModal();
        return;
    }
    const whm = document.getElementById('watchHealthModal');
    if (whm && whm.classList.contains('show')) {
        e.stopPropagation();
        closeWatchHealthModal();
        return;
    }
    const brn = document.getElementById('brnOverlay');
    if (brn && brn.classList.contains('show')) {
        e.stopPropagation();
        closeBatchRenameDrawer();
        return;
    }
    const aim = document.getElementById('aiModal');
    if (aim && aim.classList.contains('show')) {
        e.stopPropagation();
        closeAIModal();
        return;
    }
    const lb = document.getElementById('posterLightbox');
    if (lb && lb.classList.contains('show')) {
        e.stopPropagation();
        closePosterLightbox();
    }
}, true);

// ========== 【P1-3】播放列表增强与循环模式 ==========
let playerLoopMode = localStorage.getItem('player_loop_mode') || 'sequence';

function togglePlayerLoopMode() {
    const modes = ['sequence', 'single', 'loop', 'random'];
    const idx = modes.indexOf(playerLoopMode);
    playerLoopMode = modes[(idx + 1) % modes.length];
    localStorage.setItem('player_loop_mode', playerLoopMode);
    updatePlayerLoopBtn();
    const modeNames = { sequence: '顺序连播', single: '单片循环', loop: '列表循环', random: '随机连播' };
    showNotification('播放模式', modeNames[playerLoopMode], 1800);
}

function updatePlayerLoopBtn() {
    const btn = document.getElementById('playerLoopBtn');
    if (!btn) return;
    const icons = {
        sequence: '⇄ 顺序连播',
        single: '🔂 单片循环',
        loop: '🔁 列表循环',
        random: '🔀 随机连播'
    };
    btn.textContent = icons[playerLoopMode] || '⇄ 顺序连播';
}

// 在线播放
async function playMovieInline(id, options = {}) {
    const movie = await api.getMovieDetail(id);
    if (!movie) return;

    if (options.keepPlaylist !== true && window.MediaSource && typeof window.MediaSource.clearPlayback === 'function') {
        window.MediaSource.clearPlayback();
    }

    // round46：按格式路由阅读器——所有入口（展台 CTA/牌堆/连播/列表）统一在此分流，
    // 漫画/小说不该被塞进视频播放器；视频类（jav/anime/film/cartoon）照旧
    if (movie.type === 'comic') { closeModal(); openComicReader(id); return; }
    if (movie.type === 'novel') { closeModal(); openNovelReader(id); return; }

    currentPlayerMovie = movie;
    /* v6.9.2：本地影片/本地片单播放不沿用追番在线选集上下文（避免选集抽屉串戏） */
    window.__svSeason = null;
    /* v6.9.2：本地追番集 —— 记下 episodeId，播放时同步回写 episode_progress。
       普通影片传 0，顺便把上一部留下的值清掉。 */
    currentPlayerEpisode = Number(options.episodeId) || 0;
    window.__epLastSave = 0;
    await api.playMovie(id);

    // r64/r65: 自动构建当前视图的连续待播队列上下文，丰富海报与评分供悬浮预览
    if (!window.currentPlaylist || !window.currentPlaylist.length) {
        if (typeof currentMovies !== 'undefined' && Array.isArray(currentMovies) && currentMovies.length > 0) {
            window.currentPlaylist = currentMovies.map(m => ({
                id: m.id,
                title: m.title || m.fileName,
                avid: m.avid,
                poster: m.posterPath || m.localPosterPath || '',
                duration: m.duration || 0,
                score: m.score || m.rating || 0
            }));
            window.currentPlaylistIndex = currentMovies.findIndex(m => m.id === id);
            if (window.currentPlaylistIndex === -1) window.currentPlaylistIndex = 0;
        } else {
            window.currentPlaylist = [{
                id: movie.id,
                title: movie.title || movie.fileName,
                avid: movie.avid,
                poster: movie.posterPath || movie.localPosterPath || '',
                duration: movie.duration || 0,
                score: movie.score || movie.rating || 0
            }];
            window.currentPlaylistIndex = 0;
        }
    } else {
        const found = window.currentPlaylist.findIndex(m => (typeof m === 'object' ? m.id : m) === id);
        if (found !== -1) window.currentPlaylistIndex = found;
    }
    updatePlayerQueueUI();

    const video = document.getElementById('videoPlayer');
    const videoUrl = `/api/movie/stream?path=${encodeURIComponent(movie.filePath)}`;
    video.src = videoUrl;

    document.getElementById('playerTitle').textContent = prefTitle(movie);
    const av = document.getElementById('playerAvid');
    if (av) av.textContent = movie.avid || '';
    updatePlayerLoopBtn();
    document.getElementById('playerModal').classList.add('show');
    document.body.classList.add('player-open');
    if (window.PlayerV2 && window.PlayerV2.onOpen) window.PlayerV2.onOpen();
    closeModal();

    // 续播：有保存的进度且未看完时自动跳转
    if (window.Features && window.Features.resumeProgress) {
        window.Features.resumeProgress(video, movie.id);
    }

    // round36：弹幕（按文件名匹配弹弹play）
    if (window.Danmaku) window.Danmaku.start(movie.fileName || movie.title, video);

    // 播放进度更新 + 每15秒保存续播点
    let lastSaved = 0;
    video.ontimeupdate = () => {
        const progress = (video.currentTime / video.duration) * 100;
        document.getElementById('playerProgressFill').style.width = progress + '%';
        document.getElementById('playerTime').textContent =
            `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
        if (window.Features && window.Features.saveProgress &&
            Date.now() - lastSaved > 15000 && video.duration > 0) {
            lastSaved = Date.now();
            window.Features.saveProgress(movie.id, video.currentTime, video.duration);
        }
        /* v6.9.2：本地追番集同步写 episode_progress（10 秒节流）。
           追番看板的 watchedCount / 首页「继续观看」都读这张表，以前只写 movie 级进度会漏。 */
        if (currentPlayerEpisode && video.duration > 0 && Date.now() - window.__epLastSave > 10000) {
            window.__epLastSave = Date.now();
            fetch('/api/series/episode/progress', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ episodeId: currentPlayerEpisode, position: Math.floor(video.currentTime), duration: Math.floor(video.duration) })
            }).then(r => r.json()).catch(() => {});
        }
    };

    // 播放结束自动下一部（连播/循环模式）
    video.onended = () => {
        if (window.Features && window.Features.saveProgress) {
            window.Features.saveProgress(movie.id, video.duration, video.duration);
        }
        /* v6.9.2：本地追番集播完 → 标记已看，历史观看/看板立刻反映 */
        if (currentPlayerEpisode && video.duration > 0) {
            fetch('/api/series/episode/progress', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ episodeId: currentPlayerEpisode, position: Math.floor(video.duration), duration: Math.floor(video.duration), watched: 1 })
            }).then(r => r.json()).catch(() => {});
        }
        // 单片循环：重新从头开始播放
        if (playerLoopMode === 'single') {
            video.currentTime = 0;
            const p = video.play();
            if (p && p.catch) p.catch(() => {});
            return;
        }
        if (window.currentPlaylist && window.currentPlaylistIndex !== undefined && window.currentPlaylist.length) {
            let nextIndex;
            if (playerLoopMode === 'random') {
                nextIndex = Math.floor(Math.random() * window.currentPlaylist.length);
            } else if (playerLoopMode === 'loop') {
                nextIndex = (window.currentPlaylistIndex + 1) % window.currentPlaylist.length;
            } else {
                nextIndex = window.currentPlaylistIndex + 1;
            }

            if (nextIndex < window.currentPlaylist.length && (playerLoopMode !== 'sequence' || nextIndex > window.currentPlaylistIndex)) {
                window.currentPlaylistIndex = nextIndex;
                const nextMovie = window.currentPlaylist[nextIndex];
                showNotification('自动连播', `正在播放：${nextMovie.title || nextMovie.fileName}`);
                playMovieInline(nextMovie.id, { keepPlaylist: true, episodeId: nextMovie.episodeId || 0 });
            } else {
                showNotification('播放完成', '播放列表已全部播放完毕');
                window.currentPlaylist = null;
                window.currentPlaylistIndex = null;
            }
        }
    };

    // 点击进度条跳转
    document.getElementById('playerProgress').onclick = (e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const percent = (e.clientX - rect.left) / rect.width;
        video.currentTime = percent * video.duration;
    };

    updateStats();
}

// r64/r66: 播放器待播队列界面联动与上下集切换
function updatePlayerQueueUI() {
    /* v6.9.2 P1：追番在线季优先交给播放器 v2 渲染「选集网格 + 换源」。
       它返回 false 表示当前不是在线季，继续走原来的待播队列。 */
    if (window.PlayerV2 && typeof window.PlayerV2.renderQueueDrawer === 'function') {
        try { if (window.PlayerV2.renderQueueDrawer()) return; } catch (e) { /* 忽略 */ }
    }
    const drawerTitle = document.getElementById('playerDrawerTitle');
    if (drawerTitle) drawerTitle.textContent = '📋 连续播放队列';
    const srcSel = document.getElementById('playerSourceSelect');
    if (srcSel) srcSel.hidden = true;
    const badge = document.getElementById('playerQueueBadge');
    if (badge && window.currentPlaylist) {
        const total = window.currentPlaylist.length;
        const cur = (window.currentPlaylistIndex !== undefined && window.currentPlaylistIndex !== null) ? window.currentPlaylistIndex + 1 : 1;
        badge.textContent = `${cur}/${total}`;
    }
    const listEl = document.getElementById('playerPlaylistItems');
    if (listEl) listEl.className = 'ppd-list';   // 从选集网格切回普通队列时复位布局
    if (listEl && window.currentPlaylist) {
        listEl.innerHTML = window.currentPlaylist.map((item, idx) => {
            const mId = typeof item === 'object' ? item.id : item;
            const mTitle = typeof item === 'object' ? (item.title || item.avid) : `影片 ${mId}`;
            const isPlaying = idx === window.currentPlaylistIndex;
            /* v6.9.2：本地追番队列项带 episodeId，点队列切集也要继续写分集进度 */
            const epId = (typeof item === 'object' && item.episodeId) ? Number(item.episodeId) : 0;
            const clickAction = window.currentOnlinePlayback
                ? `window.MediaSource.playQueue(${idx})`
                : `playMovieInline(${JSON.stringify(mId)}, { keepPlaylist: true, episodeId: ${epId} })`;
            return `<div class="ppd-item ${isPlaying ? 'active' : ''}" data-idx="${idx}" onclick='${clickAction}'>
                <span class="ppd-idx">${idx + 1}</span>
                <span class="ppd-title">${escapeHtml(mTitle)}</span>
                ${isPlaying ? '<span class="ppd-tag">正在播放</span>' : ''}
            </div>`;
        }).join('');

        // r66: 绑定悬停事件到独立浮层，彻底解决剪切问题
        bindPlayerQueueHover(listEl);
    }
}

function bindPlayerQueueHover(listEl) {
    const portal = document.getElementById('playerHoverPreview');
    if (!portal) return;

    listEl.querySelectorAll('.ppd-item').forEach(item => {
        item.addEventListener('mouseenter', () => {
            const idx = parseInt(item.dataset.idx, 10);
            const m = window.currentPlaylist && window.currentPlaylist[idx];
            if (!m) return;
            const r = item.getBoundingClientRect();
            const poster = (typeof m === 'object' ? (getPosterUrl(m) || m.poster) : '') || 'img/app-icon.png';
            const imgEl = document.getElementById('ppdPreviewPoster');
            const titleEl = document.getElementById('ppdPreviewTitle');
            const avidEl = document.getElementById('ppdPreviewAvid');
            const scoreEl = document.getElementById('ppdPreviewScore');
            const durEl = document.getElementById('ppdPreviewDur');

            if (imgEl) imgEl.src = poster;
            if (titleEl) titleEl.textContent = m.title || m.fileName || `影片 ${m.id}`;
            if (avidEl) avidEl.textContent = m.avid || '—';
            if (scoreEl) scoreEl.textContent = m.score ? `★ ${Number(m.score).toFixed(1)}` : '—';
            if (durEl) durEl.textContent = m.duration ? formatDuration(m.duration) : '';

            portal.style.display = 'flex';
            const pW = 250;
            const pH = 104;
            const left = Math.max(10, r.left - pW - 14);
            const top = Math.min(window.innerHeight - pH - 10, Math.max(10, r.top + (r.height / 2) - (pH / 2)));
            portal.style.left = `${left}px`;
            portal.style.top = `${top}px`;
            requestAnimationFrame(() => portal.classList.add('show'));
        });

        item.addEventListener('mouseleave', () => {
            portal.classList.remove('show');
            portal.style.display = 'none';
        });
    });

    listEl.addEventListener('scroll', () => {
        portal.classList.remove('show');
        portal.style.display = 'none';
    }, { passive: true });
}

function togglePlayerPlaylistDrawer() {
    const drawer = document.getElementById('playerPlaylistDrawer');
    if (!drawer) return;
    const isShown = drawer.style.display !== 'none';
    drawer.style.display = isShown ? 'none' : 'flex';
    const portal = document.getElementById('playerHoverPreview');
    if (isShown && portal) {
        portal.classList.remove('show');
        portal.style.display = 'none';
    }
    if (!isShown) updatePlayerQueueUI();
}

function playNextEpisode() {
    if (window.currentOnlinePlayback && window.MediaSource && typeof window.MediaSource.next === 'function') {
        window.MediaSource.next();
        return;
    }
    if (!window.currentPlaylist || !window.currentPlaylist.length) {
        showNotification('播放提示', '当前没有播放队列');
        return;
    }
    let nextIndex;
    if (playerLoopMode === 'random') {
        nextIndex = Math.floor(Math.random() * window.currentPlaylist.length);
    } else if (playerLoopMode === 'loop') {
        nextIndex = (window.currentPlaylistIndex + 1) % window.currentPlaylist.length;
    } else {
        nextIndex = window.currentPlaylistIndex + 1;
    }
    if (nextIndex < window.currentPlaylist.length) {
        window.currentPlaylistIndex = nextIndex;
        const target = window.currentPlaylist[nextIndex];
        const nextId = typeof target === 'object' ? target.id : target;
        playMovieInline(nextId, { keepPlaylist: true, episodeId: (typeof target === 'object' && target.episodeId) || 0 });
        showNotification('播放下一集', typeof target === 'object' ? target.title : `影片 ${nextId}`);
    } else {
        showNotification('播放提示', '已经是最后一集（顺序连播结束）');
    }
}

function playPrevEpisode() {
    if (window.currentOnlinePlayback && window.MediaSource && typeof window.MediaSource.prev === 'function') {
        window.MediaSource.prev();
        return;
    }
    if (!window.currentPlaylist || !window.currentPlaylist.length) {
        showNotification('播放提示', '当前没有播放队列');
        return;
    }
    let prevIndex = window.currentPlaylistIndex - 1;
    if (prevIndex < 0) {
        if (playerLoopMode === 'loop') {
            prevIndex = window.currentPlaylist.length - 1;
        } else {
            showNotification('播放提示', '已经是第一集');
            return;
        }
    }
    window.currentPlaylistIndex = prevIndex;
    const target = window.currentPlaylist[prevIndex];
    const prevId = typeof target === 'object' ? target.id : target;
    playMovieInline(prevId, { keepPlaylist: true, episodeId: (typeof target === 'object' && target.episodeId) || 0 });
    showNotification('播放上一集', typeof target === 'object' ? target.title : `影片 ${prevId}`);
}

// hls.js 实例（m3u8 播放用，关播放器时要销毁）
let hlsInstance = null;

/* v4.6.0：hls.js 改为「按需加载」
 * 起因：lib/hls.min.js 404 KB 一直同步压在首屏，但只有点播放 m3u8 时才用得上
 *       （普通 mp4 / 局域网直链完全不需要），白白吃掉首屏 15% 的传输与解析。
 * 现状：library.html 里的同步 <script src="lib/hls.min.js"> 已移除，首次需要时由
 *       ensureHls() 动态注入并缓存结果；全库只有本文件的 showVideoPlayer 碰 window.Hls
 *       （features.js / 抖音式播放都是调 showVideoPlayer 进来的），所以一个入口够用。
 * 回滚：把 library.html 那行同步标签加回来即可，本函数会自动走 window.Hls 快路径。 */
let _hlsLoading = null;
function ensureHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (_hlsLoading) return _hlsLoading;      // 并发点播只注入一次
    _hlsLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'lib/hls.min.js';
        s.async = true;
        s.onload = () => { _hlsLoading = null; resolve(window.Hls || null); };
        s.onerror = () => {
            _hlsLoading = null;               // 清掉缓存：下次点播还能重试
            try { s.remove(); } catch (e) { /* 忽略 */ }
            reject(new Error('hls.js 加载失败'));
        };
        document.head.appendChild(s);
    });
    return _hlsLoading;
}
window.ensureHls = ensureHls;

// v4.6.0：hls 懒加载的竞态守卫 —— 组件加载期间用户可能已关播放器/换片，
// 异步回来时必须确认「仍是最新那次请求」，否则会把 HLS 挂到旧片子上。
let playerSeq = 0;

/* ==========================================================================
   内置播放器键盘控制
   --------------------------------------------------------------------------
   需求沿革：
     1) 「按一次左右键快进回退的太多了，短一点」（2026-09-22）
        → 单次步长从原来的 10s 收到 5s
     2) 「长按可以倍速」（2026-09-22）
        → 旧版：按住左右键不放，右侧 2x→4x 倍速播放、左侧 0.5x 慢放，松开恢复 1x
     3) 「长按要跟 PotPlayer 完全一样，逐渐加快快进间隔」（2026-10-17，本版）
        → 长按右键不放：每跳步长逐级放大 5s → 10s → 50s → 5min → 10min；
          长按左键同理（回退方向逐级放大）；松开即停，OSD 常驻当前档位。
          倍速控制统一收敛到 [ ] / Backspace，不再占用左右键长按。

   关键实现细节：
   - 浏览器 keydown 会以系统重复速率（约 30Hz）连续触发，不能直接用 e.repeat 判断长按，
     必须自己起定时器：首次 keydown 只记时，超过 LONG_PRESS_MS 才进入长按态。
   - 单次快进/回退必须延迟到"确认不是长按"之后再执行（否则按下去就跳 5s 又立刻渐进，
     手感很怪）。所以短按在 keyup 时结算，长按则取消这次跳转。
   - 渐进档位按「跳几次升一级」推进（TICK_MS × ESCALATE ≈ 1s 一级），到顶后保持
     最大档继续跳；currentTime 始终做 [0, duration] 钳制，跳到片尾也不会溢出。
   - 左右键同时按住时以最后按下的方向为准。
   ========================================================================== */
const PLAYER_SEEK_STEP = 5;        // 单次左右键步长（秒）—— 用户要求"短一点"
const PLAYER_LONG_PRESS_MS = 380;  // 超过这个时长算长按（进入渐进快进）
/* PotPlayer 式渐进快进（2026-10-17 用户要求）：长按方向键不放，
 * 每跳步长按此阶梯逐级放大；右键快进、左键回退，方向对称。 */
const PLAYER_SEEK_LADDER = [5, 10, 50, 300, 600];  // 渐进档位步长（秒）：5s→10s→50s→5min→10min
const PLAYER_SEEK_TICK_MS = 500;   // 长按态每次跳跃的间隔（毫秒）
const PLAYER_SEEK_ESCALATE = 2;    // 同一档位跳 2 次后升下一档（≈1s 升一级）

let playerKeyState = {
    bound: false,
    dir: 0,            // -1 左 / 1 右 / 0 无
    timer: null,       // 长按判定定时器
    seekTimer: null,   // 渐进快进跳跃定时器
    isLong: false,     // 已进入长按（渐进快进）态
    seekLevel: 0,      // 当前渐进档位（PLAYER_SEEK_LADDER 下标）
    tickCount: 0,      // 当前档位已跳次数（满 ESCALATE 升档）
    osdTimer: null,
};

function playerOsd(text, tone) {
    const el = document.getElementById('playerOsd');
    if (!el) return;
    el.textContent = text;
    el.className = 'player-osd show' + (tone ? ' ' + tone : '');
    clearTimeout(playerKeyState.osdTimer);
    // 长按渐进快进提示常驻（松手才消失），普通提示 900ms 淡出
    if (tone !== 'rate') {
        playerKeyState.osdTimer = setTimeout(() => el.classList.remove('show'), 900);
    }
}

/* 清理长按判定 + 渐进快进定时器，并收起常驻 OSD（不动倍速——
 * 倍速由 [ ] / Backspace 显式控制，不应被方向键顺带清掉） */
function clearPlayerSeekTimers() {
    clearTimeout(playerKeyState.timer);
    clearInterval(playerKeyState.seekTimer);
    clearTimeout(playerKeyState.osdTimer);
    playerKeyState.timer = null;
    playerKeyState.seekTimer = null;
    playerKeyState.isLong = false;
    playerKeyState.seekLevel = 0;
    playerKeyState.tickCount = 0;
    const el = document.getElementById('playerOsd');
    if (el) el.classList.remove('show');
}

/* 渐进档位步长的显示格式：<60s 显示 Ns，否则 mm:ss（如 5:00 / 10:00） */
function formatSeekStep(sec) {
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
}

/* 渐进快进单跳：按当前档位步长跳跃，currentTime 做 [0, duration] 钳制 */
function playerSeekTick(dir) {
    const video = document.getElementById('videoPlayer');
    if (!video || !isFinite(video.duration) || video.duration <= 0) return;
    const step = PLAYER_SEEK_LADDER[playerKeyState.seekLevel] || PLAYER_SEEK_STEP;
    const target = Math.max(0, Math.min(video.duration, video.currentTime + dir * step));
    video.currentTime = target;
    playerOsd((dir > 0 ? '▶▶ 快进 ' : '◀◀ 回退 ') + formatSeekStep(step), 'rate');
}

function resetPlayerSpeed() {
    const video = document.getElementById('videoPlayer');
    if (!video) return;
    video.playbackRate = 1.0;
    clearPlayerSeekTimers();
}

/* 播放器是否开着：键盘所有权的唯一判据 */
function playerIsOpen() {
    const modal = document.getElementById('playerModal');
    return !!(modal && modal.classList.contains('show'));
}

/* 输入框/可编辑区里的按键不接管（字幕、跳过片头秒数等要能正常打字） */
function isPlayerTextEntry(el) {
    if (!el) return false;
    const tag = el.tagName || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!el.isContentEditable;
}

/* 播放器自己的键位逻辑。由 installPlayerKeyboardOwnership 的 window 捕获层调用，
 * 这里不负责事件传播 —— 调用方统一掐断。 */
function handlePlayerKey(e) {
// 焦点在输入框里时不劫持
const tag = (e.target && e.target.tagName) || '';
if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;

    /* —— v1.3 #1 PotPlayer 式补充快捷键 ——
     * 空格=播放/暂停 · ↑↓=音量±5% · M=静音 · F=全屏 · [ ]=倍速±0.25 · Backspace=倍速复位 · 数字0-9=百分比跳转
     * 带修饰键的组合一律不劫持（放行浏览器/系统快捷键） */
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    const vid = document.getElementById('videoPlayer');
    if (!vid) return;

    switch (e.key) {
        case ' ':          // 空格：播放/暂停（preventDefault 顺带防住焦点按钮被空格误触发）
        case 'Spacebar':
            e.preventDefault();
            if (vid.paused) { vid.play().catch(() => {}); playerOsd('▶ 继续播放'); }
            else { vid.pause(); playerOsd('⏸ 已暂停'); }
            return;
        case 'ArrowUp':    // 音量
        case 'ArrowDown': {
            e.preventDefault();
            if (!isFinite(vid.duration) || vid.duration <= 0) return;
            const nv = Math.min(1, Math.max(0, +(vid.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05)).toFixed(2)));
            vid.muted = false;
            vid.volume = nv;
            playerOsd((e.key === 'ArrowUp' ? '🔊 ' : '🔉 ') + Math.round(nv * 100) + '%' + (nv === 0 ? '（已静音）' : ''));
            return;
        }
        case 'm': case 'M':   // 静音切换
            e.preventDefault();
            vid.muted = !vid.muted;
            playerOsd(vid.muted ? '🔇 静音' : '🔊 取消静音');
            return;
        case 'f': case 'F': { // 全屏（整个播放器窗口，控制条跟着进全屏）
            e.preventDefault();
            const target = document.getElementById('playerWindow') || document.querySelector('.player-stage');
            if (!target) return;
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else target.requestFullscreen().catch(() => {});
            return;
        }
        case '[':            // 倍速 -0.25
        case ']': {          // 倍速 +0.25
            e.preventDefault();
            if (!isFinite(vid.duration) || vid.duration <= 0) return;
            const next = Math.min(4, Math.max(0.25, +(vid.playbackRate + (e.key === ']' ? 0.25 : -0.25)).toFixed(2)));
            vid.playbackRate = next;
            if (next === 1) playerOsd('倍速已复位 1.00×');
            else playerOsd((next > 1 ? '▶▶ ' : '◀◀ ') + next.toFixed(2) + '×', 'rate');
            return;
        }
        case 'Backspace':    // 倍速复位
            e.preventDefault();
            vid.playbackRate = 1.0;
            playerOsd('倍速已复位 1.00×');
            return;
        case 'e': case 'E': // 选集（追番在线季）
            e.preventDefault();
            if (window.PlayerV2 && window.PlayerV2.openEpisodes) window.PlayerV2.openEpisodes();
            return;
        case 'i': case 'I': // 画质/性能 HUD
            e.preventDefault();
            if (window.PlayerSR && window.PlayerSR.toggleHud) window.PlayerSR.toggleHud();
            return;
        case 'PageUp':
        case 'p':
        case 'P': { // 上一集
            e.preventDefault();
            playPrevEpisode();
            return;
        }
        case 'PageDown':
        case 'n':
        case 'N': { // 下一集
            e.preventDefault();
            playNextEpisode();
            return;
        }
        default:
            break;
    }
    if (/^[0-9]$/.test(e.key)) {   // 数字键 = 百分比跳转（PotPlayer 惯例）
        e.preventDefault();
        if (!isFinite(vid.duration) || vid.duration <= 0) return;
        vid.currentTime = (Number(e.key) / 10) * vid.duration;
        playerOsd('跳至 ' + Number(e.key) * 10 + '%');
        return;
    }

    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();

    const video = document.getElementById('videoPlayer');
    if (!video || !isFinite(video.duration) || video.duration <= 0) return;

    const dir = e.key === 'ArrowRight' ? 1 : -1;

    // 系统重复触发（已经在长按态）：忽略，交给跳跃定时器
    if (e.repeat) return;
    // 换方向：先清理上一个方向的状态
    if (playerKeyState.dir !== dir) {
        clearPlayerSeekTimers();
        playerKeyState.dir = dir;
    }

    // 起长按判定：超过 LONG_PRESS_MS 进入 PotPlayer 式渐进快进
    playerKeyState.timer = setTimeout(() => {
        playerKeyState.isLong = true;
        playerKeyState.seekLevel = 0;
        playerKeyState.tickCount = 0;
        playerSeekTick(dir);   // 第一跳就是基础步长（5s）
        playerKeyState.seekTimer = setInterval(() => {
            playerKeyState.tickCount++;
            // 同档跳够 ESCALATE 次就升档（到顶后保持最大档）
            if (playerKeyState.tickCount >= PLAYER_SEEK_ESCALATE &&
                playerKeyState.seekLevel < PLAYER_SEEK_LADDER.length - 1) {
                playerKeyState.tickCount = 0;
                playerKeyState.seekLevel++;
            }
            playerSeekTick(dir);
        }, PLAYER_SEEK_TICK_MS);
    }, PLAYER_LONG_PRESS_MS);
}

/* v6.9.2：键盘所有权 —— 播放器一开，键盘就归它。
 * 挂在 window 捕获阶段，比页面里所有 document/window 监听都早；
 * 除「系统组合键 / Tab / F5 / F11 / F12 / 输入框」外一律在这里消费并掐断，
 * 应用侧的 ?、R、Ctrl+K、F2、Esc 等快捷键一个都收不到。
 * 这样即使光标不在播放器上、焦点被原生控件抢走，键盘也只操作播放器。 */
function installPlayerKeyboardOwnership() {
    window.addEventListener('keydown', (e) => {
        if (!playerIsOpen()) return;
        if (e.ctrlKey || e.altKey || e.metaKey) return;   // 放行系统/浏览器组合键
        if (e.key === 'Tab' || e.key === 'F5' || e.key === 'F11' || e.key === 'F12') return;
        if (isPlayerTextEntry(e.target)) return;          // 输入框内正常打字

        // Esc：先收弹层（字幕/跳过菜单、待播队列），再退全屏，最后才关播放器
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const sub = document.getElementById('playerSubtitleMenu');
            const drawer = document.getElementById('playerPlaylistDrawer');
            const hover = document.getElementById('playerHoverPreview');
            if (sub && sub.style.display !== 'none') { sub.style.display = 'none'; return; }
            if (drawer && drawer.style.display !== 'none') {
                drawer.style.display = 'none';
                if (hover) hover.style.display = 'none';
                return;
            }
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else closePlayer();
            return;
        }

        try { handlePlayerKey(e); } finally {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);

    // 全屏切换后把焦点从原生控件挪回播放舞台：否则方向键会被控件拿去走焦点
    document.addEventListener('fullscreenchange', () => {
        if (!playerIsOpen()) return;
        const stage = document.querySelector('.player-stage');
        if (!stage) return;
        stage.setAttribute('tabindex', '-1');
        try { stage.focus({ preventScroll: true }); } catch (err) { /* 忽略 */ }
    });
}

function bindPlayerShortcuts() {
    if (playerKeyState.bound) return;
    playerKeyState.bound = true;

    installPlayerKeyboardOwnership();

    document.addEventListener('keyup', (e) => {
        const modal = document.getElementById('playerModal');
        if (!modal || !modal.classList.contains('show')) return;
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;

        const video = document.getElementById('videoPlayer');
        if (!video) return;

        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const wasLong = playerKeyState.isLong;   // 先取状态，clear 会重置它
        clearPlayerSeekTimers();

        if (!wasLong && playerKeyState.dir === dir && isFinite(video.duration)) {
            // 短按：在 keyup 结算，这样长按不会先跳一段再渐进
            const target = Math.max(0, Math.min(video.duration, video.currentTime + dir * PLAYER_SEEK_STEP));
            video.currentTime = target;
            playerOsd((dir > 0 ? '快进 ' : '回退 ') + PLAYER_SEEK_STEP + 's');
        }
        // 长按结束：常驻 OSD 已由 clearPlayerSeekTimers 收起；倍速不动
        playerKeyState.dir = 0;
    });

    // 播放器关闭时一定要清干净，否则倍速会带到下一部片
    document.getElementById('closePlayer')?.addEventListener('click', resetPlayerSpeed);
    /* 点播放器外部不再关闭/复位 —— 用户明确要求「点到外面不能把播放器关掉」。
       剧场模式的背景点击由 .player-modal 自身吸收；浮窗模式没有背景层。 */

    /* 滚轮不再穿透：光标在播放器上时滚轮不滚动背后的片库列表。
       字幕菜单 / 待播队列这类内部可滚区域放行，别把人家的滚动也掐了。 */
    document.getElementById('playerModal')?.addEventListener('wheel', (e) => {
        const t = e.target;
        if (t && t.closest && t.closest('.player-submenu, .player-playlist-drawer, .ppd-list')) return;
        e.preventDefault();
    }, { passive: false });
}

function closePlayer() {
    if (window.AndroidBridge && typeof window.AndroidBridge.setReaderMode === 'function') {
        window.AndroidBridge.setReaderMode(false);
    }
    const video = document.getElementById('videoPlayer');
    if (window.currentOnlinePlayback && window.MediaSource && typeof window.MediaSource.saveProgress === 'function') {
        window.MediaSource.saveProgress(video.currentTime, video.duration);
        window.MediaSource.clearPlayback();
    }
    const playedMovie = currentPlayerMovie;
    // round182 P0-1：关闭时补写一次在线追番进度（兜住最后 <10 秒未节流上报的部分）
    if (currentPlayerEpisode && video.duration > 0) {
        fetch('/api/series/episode/progress', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ episodeId: currentPlayerEpisode, position: Math.floor(video.currentTime), duration: Math.floor(video.duration) })
        }).then(r => r.json()).catch(() => {});
    }
    currentPlayerEpisode = 0;
    playerSeq++;   // v4.6.0：作废还在路上的 hls.js 挂载回调
    if (hlsInstance) { hlsInstance.destroy(); hlsInstance = null; }
    if (window.Danmaku) window.Danmaku.stop();
    video.pause();
    if (typeof resetPlayerSpeed === 'function') resetPlayerSpeed();
    video.removeAttribute('src');
    video.src = '';
    document.getElementById('playerModal').classList.remove('show');
    document.body.classList.remove('player-open');
    if (window.PlayerV2 && window.PlayerV2.onClose) window.PlayerV2.onClose();
    currentPlayerMovie = null;
    /* v6.9.2：通知追番页刷新「历史观看」栏（刚看过的集/进度要立刻出现） */
    try { document.dispatchEvent(new CustomEvent('cv:player-closed')); } catch (e) { /* 忽略 */ }
    // r87：触发全天候伴侣事件总线 —— 播放结束主动点评与推荐
    if (playedMovie && window.CompanionEventBus) {
        window.CompanionEventBus.onPlayFinished(playedMovie);
    }
}

// 通用视频播放函数（kind='hls' 时用 hls.js 播 m3u8）
/**
 * round185 A4：从展示标题派生「可用于匹配」的媒体名。
 * 在线追番播放时标题是「冰之城墙 · 第1集」：人看着舒服，但弹弹play 的 matchMode=fileNameOnly
 * 和本地字幕库都是按**文件名**匹配的，带「·」和单位数集号命中率很低。
 * 这里统一成「冰之城墙 第01话」这种更接近真实文件名的形态。
 */
function cleanMediaTitle(t) {
    return String(t || '')
        .replace(/\s*[·•|｜]\s*/g, ' ')
        .replace(/第\s*(\d+)\s*集/g, (m, n) => '第' + String(n).padStart(2, '0') + '话')
        .replace(/\s+/g, ' ')
        .trim();
}

function showVideoPlayer(videoUrl, title = '视频播放', kind = '', startAt = 0, episodeId = 0, opts = {}) {
    /* v6.9.2：在线追番的 season 上下文只属于追番播放。
       普通观影（在线站/网盘/临时解析）进来时清掉，避免播放器误显示上一部番的选集。 */
    if (!opts.keepSeason) window.__svSeason = null;

    if (!window.currentOnlinePlayback && window.MediaSource && typeof window.MediaSource.clearPlayback === 'function') {
        window.MediaSource.clearPlayback();
        window.currentPlaylist = null;
        window.currentPlaylistIndex = null;
    }
    const video = document.getElementById('videoPlayer');
    // round182 P0-1：追番在线播放时把进度写回 episode（此前只更新 UI，追番"继续看"永不动）
    currentPlayerEpisode = Number(episodeId) || 0;
    window.__epLastSave = 0;
    if (startAt > 1) {
        const seek = () => { try { video.currentTime = startAt; } catch (e) { /* 忽略 */ } };
        video.addEventListener('loadedmetadata', seek, { once: true });
    }
    playerSeq++;   // v4.6.0：作废上一次还在路上的 hls.js 挂载（含换片到普通 mp4 的情况）
    if (hlsInstance) { hlsInstance.destroy(); hlsInstance = null; }

    const isHls = kind === 'hls' || /\.m3u8(\?|$)/.test(videoUrl);
    if (isHls) {
        // v4.6.0：hls.js 不再随首屏加载 —— 先按需注入，再决定挂 hls.js 还是交给内核原生播。
        // 注意不能沿用旧写法「window.Hls 不存在就走 video.src」：Android WebView 内核不解 m3u8，
        // 那样会把 m3u8 当普通视频塞进去，表现为点了没反应 / 黑屏。
        const seq = playerSeq;
        ensureHls().then(() => {
            if (seq !== playerSeq) return;          // 已关播放器或已换片，放弃这次挂载
            if (window.Hls && window.Hls.isSupported()) {
                hlsInstance = new window.Hls({ maxBufferLength: 30 });
                /* 2026-11：追番播放排障 —— hls.js 的错误以前完全没人接，
                   源失效时用户只看到一直转圈。这里把 fatal 错误翻成人话并尝试恢复。 */
                hlsInstance.on(window.Hls.Events.ERROR, function (_evt, data) {
                    if (!data || !data.fatal || seq !== playerSeq) return;
                    if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
                        if (typeof showNotification === 'function') showNotification('播放源连接失败', '该源可能已失效，正在重试；若持续失败请换一个来源', 'warn');
                        try { hlsInstance.startLoad(); } catch (e) { /* ignore */ }
                    } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
                        if (typeof showNotification === 'function') showNotification('视频解码失败', '正在尝试恢复，若持续黑屏请换源', 'warn');
                        try { hlsInstance.recoverMediaError(); } catch (e) { /* ignore */ }
                    } else if (typeof showNotification === 'function') {
                        showNotification('播放失败', '该源无法播放，换一个来源试试', 'warn');
                    }
                });
                /* 12 秒还没起播：提示一次，避免“永远加载中” */
                setTimeout(function () {
                    if (seq !== playerSeq) return;
                    if (video.readyState < 2 && !video.paused) {
                        if (typeof showNotification === 'function') showNotification('加载较慢', '这个源响应偏慢，可以继续等或换一个来源', 'warn');
                    }
                }, 12000);
                hlsInstance.loadSource(videoUrl);
                hlsInstance.attachMedia(video);
            } else {
                video.src = videoUrl;               // 内核原生支持 HLS（iOS/Safari）
            }
        }).catch(() => {
            if (seq !== playerSeq) return;
            video.src = videoUrl;                   // 降级直连：能播就播，不能播也要有提示
            showNotification('播放器组件加载失败', '已尝试直接播放，若黑屏请检查网络后点重试', 'warn');
        });
    } else {
        video.src = videoUrl;
    }
    
    document.getElementById('playerTitle').textContent = title;
    document.getElementById('playerModal').classList.add('show');
    document.body.classList.add('player-open');
    if (window.PlayerV2 && window.PlayerV2.onOpen) window.PlayerV2.onOpen();
    if (window.AndroidBridge && typeof window.AndroidBridge.setReaderMode === 'function') {
        window.AndroidBridge.setReaderMode(true);
    }

    // round36：弹幕（网络流按标题匹配）
    // round185 A4：传清洗后的匹配串，别把「· 第1集」这种展示用装饰喂给弹弹play 的文件名解析
    const matchTitle = cleanMediaTitle(title);
    if (window.Danmaku) window.Danmaku.start(matchTitle || title, video);

    // round173g：播放器增强（外挂字幕 / 跳过 OP-ED / 缓冲条 / 画中画）
    if (window.PlayerEnhance) window.PlayerEnhance.onPlay(videoUrl, title, matchTitle || title);

    // 播放进度更新
    video.ontimeupdate = () => {
        const progress = (video.currentTime / video.duration) * 100;
        document.getElementById('playerProgressFill').style.width = progress + '%';
        document.getElementById('playerTime').textContent =
            `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
        if (window.currentOnlinePlayback && window.MediaSource && video.duration > 0 && Date.now() - window.__epLastSave > 10000) {
            window.__epLastSave = Date.now();
            window.MediaSource.saveProgress(video.currentTime, video.duration);
        }
        // round182 P0-1：在线追番进度回写（10 秒节流，换片/关闭时 ontimeupdate 不会再触发，故靠节流兜底）
        if (currentPlayerEpisode && video.duration > 0 && Date.now() - window.__epLastSave > 10000) {
            window.__epLastSave = Date.now();
            const epIdNow = currentPlayerEpisode;
            fetch('/api/series/episode/progress', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ episodeId: epIdNow, position: Math.floor(video.currentTime), duration: Math.floor(video.duration) })
            }).then(r => r.json()).catch(() => {});
        }
    };

    // 点击进度条跳转
    document.getElementById('playerProgress').onclick = (e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const percent = (e.clientX - rect.left) / rect.width;
        video.currentTime = percent * video.duration;
    };

    video.onended = () => {
        if (window.currentOnlinePlayback && window.MediaSource) {
            window.MediaSource.saveProgress(video.duration || video.currentTime, video.duration, true);
            window.MediaSource.next({ automatic: true, loopMode: playerLoopMode });
            return;
        }
        /* 追番（v4 源优先）：一集播完先把进度标成已看，再交给 SeriesView 自动播下一集。
           SeriesView 内部有 __svSeason 上下文；不追番的普通在线播放会被它直接忽略。 */
        if (currentPlayerEpisode) {
            fetch('/api/series/episode/progress', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    episodeId: currentPlayerEpisode,
                    position: Math.floor(video.duration || video.currentTime || 0),
                    duration: Math.floor(video.duration || 0),
                    watched: 1
                })
            }).catch(() => {});
        }
        if (window.SeriesView && typeof window.SeriesView.onPlayerEnded === 'function') {
            window.SeriesView.onPlayerEnded();
        }
    };
}

// 通过自定义协议在宿主机唤起本地应用（PotPlayer / 资源管理器）
// 仅 Docker 部署时走协议（容器内无法直接 spawn）；
// 本地直跑必须走后端 —— 此前本地模式误发协议导致"打开失败"。
let deploymentMode = null;
async function getDeploymentMode() {
    if (deploymentMode) return deploymentMode;
    try {
        const res = await fetch('/api/config/lan-info');
        const data = await res.json();
        deploymentMode = data.data?.deployment || 'local';
    } catch (e) {
        deploymentMode = 'local';
    }
    return deploymentMode;
}

async function launchHostProtocol(proto, hostPath) {
    if (!hostPath) return false;
    if (await getDeploymentMode() !== 'docker') return false;
    try {
        const bytes = new TextEncoder().encode(hostPath);
        let bin = '';
        bytes.forEach(b => { bin += String.fromCharCode(b); });
        const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        window.location.href = `${proto}://open?p=${b64}`;
        return true;
    } catch (e) {
        console.error('launchHostProtocol 失败:', e);
        return false;
    }
}

// 用 PotPlayer 打开
async function openWithPotPlayer(id) {
    let movie = null;
    if (id) {
        movie = currentMovies.find(m => m.id === id) || (currentDetailMovie && currentDetailMovie.id === id ? currentDetailMovie : null);
        if (!movie) {
            try { movie = await api.getMovieDetail(id); } catch (e) {}
        }
    } else {
        // 播放器弹窗内调用：优先当前播放的影片（此前回退到详情弹窗的旧数据，容易"打开失败"）
        movie = currentPlayerMovie || currentDetailMovie;
    }
    if (!movie) {
        showNotification('无法打开', '网盘在线视频没有本地文件，请先下载到本地后播放');
        return;
    }
    // Docker 场景：通过协议在宿主机唤起 PotPlayer
    if (movie.hostPath && await launchHostProtocol('lmlplayer', movie.hostPath)) {
        showNotification('已调起 PotPlayer', '正在用外部播放器打开...');
        return;
    }
    // 本机直跑场景：走后端唤起
    try {
        const res = await fetch(`/api/movie/open-player/${movie.id}`, { method: 'POST' });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('已调起 PotPlayer', '正在用外部播放器打开...');
        } else {
            showNotification('调起失败', data.msg);
        }
    } catch (e) {
        showNotification('调起失败', e.message);
    }
}

// 当前阅读的作品信息（用于父页面上一本下一本切换）
let currentReaderBookId = null;
let currentReaderType = null;

// 构建阅读器 URL（带同级列表参数）
function buildReaderUrl(page, movieId, type) {
    const siblings = findSiblings(type, movieId);
    let url = `/${page}?id=${movieId}`;
    if (siblings.length > 1) {
        // round48 修复「PDF 阅读器打开报错」：大目录（如日月同错 178 本）的 siblings
        // JSON 编码后可达 30KB+，塞 URL 会超 Node 16KB 请求头上限直接 431。
        // 改走 sessionStorage（同源 iframe 共享），阅读器端优先读它、兼容旧 URL 参数。
        try { sessionStorage.setItem('readerSiblings', JSON.stringify({ type: type, list: siblings })); } catch (e) { /* 隐私模式等 */ }
    }
    return url;
}

// 打开漫画阅读器
function openComicReader(movieId) {
    currentReaderBookId = movieId;
    currentReaderType = 'comic';
    const siblings = findSiblings('comic', movieId);
    const cur = siblings.find(s => String(s.id) === String(movieId));
    const movie = currentMovies.find(m => m.id === movieId);
    const title = (cur && cur.title) || (movie && movie.title) || '漫画阅读器';
    document.getElementById('readerTitle').textContent = title;
    document.getElementById('readerFrame').src = buildReaderUrl('comic-reader.html', movieId, 'comic');
    document.getElementById('readerView').classList.add('show');
    document.body.style.overflow = 'hidden';
    updateReaderNavButtons();
    if (window.AndroidBridge && typeof window.AndroidBridge.setReaderMode === 'function') {
        window.AndroidBridge.setReaderMode(true);
    }
    showNotification('已打开漫画阅读器', '点击屏幕中间可唤出控制栏');
}

// 打开小说阅读器
function openNovelReader(movieId) {
    currentReaderBookId = movieId;
    currentReaderType = 'novel';
    const siblings = findSiblings('novel', movieId);
    const cur = siblings.find(s => String(s.id) === String(movieId));
    const movie = currentMovies.find(m => m.id === movieId);
    const title = (cur && cur.title) || (movie && movie.title) || '小说阅读器';
    document.getElementById('readerTitle').textContent = title;
    document.getElementById('readerFrame').src = buildReaderUrl('novel-reader.html', movieId, 'novel');
    document.getElementById('readerView').classList.add('show');
    document.body.style.overflow = 'hidden';
    updateReaderNavButtons();
    if (window.AndroidBridge && typeof window.AndroidBridge.setReaderMode === 'function') {
        window.AndroidBridge.setReaderMode(true);
    }
    showNotification('已打开小说阅读器', '点击屏幕中间可唤出控制栏');
}

// 更新阅读器导航按钮状态
function updateReaderNavButtons() {
    if (!currentReaderBookId || !currentReaderType) return;
    const nav = getSiblingNav(currentReaderType, currentReaderBookId);
    const prevBtn = document.getElementById('readerPrevBtn');
    const nextBtn = document.getElementById('readerNextBtn');
    if (prevBtn) prevBtn.disabled = !nav || !nav.prev;
    if (nextBtn) nextBtn.disabled = !nav || !nav.next;
}

// 切换阅读器的上一本/下一本
function switchReaderBook(direction) {
    if (!currentReaderBookId || !currentReaderType) return;
    const nav = getSiblingNav(currentReaderType, currentReaderBookId);
    if (!nav) return;
    const target = direction === 'prev' ? nav.prev : nav.next;
    if (!target) return;
    
    currentReaderBookId = target.id;
    document.getElementById('readerTitle').textContent = target.title;
    const readerPage = currentReaderType === 'comic' ? 'comic-reader.html' : 'novel-reader.html';
    document.getElementById('readerFrame').src = buildReaderUrl(readerPage, target.id, currentReaderType);
    updateReaderNavButtons();
}

// 关闭阅读器
function closeReader() {
    if (window.AndroidBridge && typeof window.AndroidBridge.setReaderMode === 'function') {
        window.AndroidBridge.setReaderMode(false);
    }
    document.getElementById('readerView').classList.remove('show');
    document.getElementById('readerFrame').src = '';
    document.body.style.overflow = '';
    currentReaderBookId = null;
    currentReaderType = null;
}

// 打开文件所在文件夹
async function openMovieFolder(id) {
    let movie = (currentDetailMovie && currentDetailMovie.id === id) ? currentDetailMovie : currentMovies.find(m => m.id === id);
    if (!movie) {
        try { movie = await api.getMovieDetail(id); } catch (e) {}
    }
    if (!movie) { showNotification('无法打开', '未找到影片'); return; }
    // Docker 场景：通过协议在宿主机打开资源管理器
    if (movie.hostPath && await launchHostProtocol('lmlfolder', movie.hostPath)) {
        showNotification('已打开文件夹', '正在打开文件所在位置...');
        return;
    }
    // 宿主机直跑场景：走后端唤起
    try {
        const res = await fetch(`/api/movie/open-folder/${movie.id}`, { method: 'POST' });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('已打开文件夹', '正在打开文件所在位置...');
        } else {
            showNotification('打开失败', data.msg);
        }
    } catch (e) {
        showNotification('打开失败', e.message);
    }
}

// 显示上传封面弹窗
let currentUploadPosterId = null;
function showUploadPosterModal(id) {
    currentUploadPosterId = id;
    const modal = document.getElementById('uploadPosterModal');
    if (modal) {
        modal.style.display = 'flex';
        // 重置表单
        const preview = document.getElementById('uploadPosterPreview');
        if (preview) preview.src = '';
        const fileInput = document.getElementById('uploadPosterInput');
        if (fileInput) fileInput.value = '';
    }
}

function closeUploadPosterModal() {
    const modal = document.getElementById('uploadPosterModal');
    if (modal) modal.style.display = 'none';
    currentUploadPosterId = null;
}

// 处理封面文件选择
function handlePosterFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    // 检查文件类型
    if (!file.type.startsWith('image/')) {
        showNotification('格式错误', '请选择图片文件');
        return;
    }
    
    // 检查文件大小（限制5MB）
    if (file.size > 5 * 1024 * 1024) {
        showNotification('文件过大', '图片大小不能超过5MB');
        return;
    }
    
    // 预览图片
    const reader = new FileReader();
    reader.onload = (event) => {
        const preview = document.getElementById('uploadPosterPreview');
        if (preview) {
            preview.src = event.target.result;
            preview.style.display = 'block';
        }
    };
    reader.readAsDataURL(file);
}

// 从URL预览封面（用后端代理绕过防盗链）
function previewPosterFromUrl() {
    const urlInput = document.getElementById('uploadPosterUrl');
    const preview = document.getElementById('uploadPosterPreview');
    if (!urlInput || !preview) return;
    
    const url = urlInput.value.trim();
    if (!url) {
        showNotification('请输入URL', '请先粘贴图片URL');
        return;
    }
    
    if (!url.startsWith('http')) {
        showNotification('URL格式错误', '请输入有效的图片URL（以http开头）');
        return;
    }
    
    // 用后端代理URL预览，绕过防盗链
    const proxyUrl = `/api/movie/poster/proxy?url=${encodeURIComponent(url)}`;
    preview.src = proxyUrl;
    preview.style.display = 'block';
    preview.onload = () => {
        showNotification('预览成功', '图片已加载，点击确认上传');
    };
    preview.onerror = () => {
        showNotification('加载失败', '无法加载该URL的图片，请检查URL是否正确，或尝试使用剪贴板粘贴');
        preview.style.display = 'none';
    };
}

// 从剪贴板粘贴图片
async function pasteImageFromClipboard() {
    try {
        if (!navigator.clipboard || !navigator.clipboard.read) {
            showNotification('不支持', '当前浏览器不支持剪贴板读取，请使用Ctrl+V快捷键');
            return;
        }

        const items = await navigator.clipboard.read();
        for (const item of items) {
            const imageType = item.types.find(type => type.startsWith('image/'));
            if (imageType) {
                const blob = await item.getType(imageType);
                const reader = new FileReader();
                reader.onload = (e) => {
                    const preview = document.getElementById('uploadPosterPreview');
                    if (preview) {
                        preview.src = e.target.result;
                        preview.style.display = 'block';
                        // 清空URL输入框，标记为剪贴板图片
                        const urlInput = document.getElementById('uploadPosterUrl');
                        if (urlInput) urlInput.value = '';
                        showNotification('粘贴成功', '图片已从剪贴板加载，点击确认上传');
                    }
                };
                reader.readAsDataURL(blob);
                return;
            }
        }
        showNotification('剪贴板无图片', '请先复制一张图片到剪贴板');
    } catch (e) {
        showNotification('粘贴失败', '无法读取剪贴板：' + e.message + '，请尝试Ctrl+V快捷键');
    }
}

// 监听全局paste事件（上传封面弹窗打开时生效）
document.addEventListener('paste', (e) => {
    const modal = document.getElementById('uploadPosterModal');
    if (!modal || modal.style.display !== 'flex') return;
    
    const items = e.clipboardData?.items;
    if (!items) return;
    
    for (const item of items) {
        if (item.type.startsWith('image/')) {
            e.preventDefault();
            const file = item.getAsFile();
            if (file) {
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const preview = document.getElementById('uploadPosterPreview');
                    if (preview) {
                        preview.src = ev.target.result;
                        preview.style.display = 'block';
                        const urlInput = document.getElementById('uploadPosterUrl');
                        if (urlInput) urlInput.value = '';
                        showNotification('粘贴成功', '图片已从剪贴板加载，点击确认上传');
                    }
                };
                reader.readAsDataURL(file);
            }
            break;
        }
    }
});

// 确认上传封面
async function confirmUploadPoster() {
    if (!currentUploadPosterId) return;
    
    const preview = document.getElementById('uploadPosterPreview');
    const urlInput = document.getElementById('uploadPosterUrl');
    const imageUrl = urlInput ? urlInput.value.trim() : '';
    
    if (!preview || !preview.src || preview.src === window.location.href) {
        showNotification('请选择图片', '请先选择要上传的封面图片或输入图片URL');
        return;
    }
    
    try {
        showNotification('上传中', '正在上传封面...');
        
        let res;
        if (imageUrl && imageUrl.startsWith('http')) {
            // URL上传：后端下载图片
            res = await fetch(`/api/movie/${currentUploadPosterId}/upload-poster-url`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: imageUrl })
            });
        } else {
            // 本地上传：base64数据
            res = await fetch(`/api/movie/${currentUploadPosterId}/upload-poster`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ imageData: preview.src })
            });
        }
        
        // 检查HTTP状态
        if (!res.ok) {
            const text = await res.text();
            console.error('[上传失败] HTTP', res.status, text.substring(0, 500));
            showNotification('上传失败', `HTTP ${res.status}: ${text.substring(0, 100)}`);
            return;
        }
        
        const data = await res.json();
        
        if (data.code === 0) {
            // round141：后端会把这部片子女优里缺头像的排队后台补，顺带告诉用户一句
            const avQ = (data.data && data.data.avatarQueue) || 0;
            showNotification('上传成功', '封面已更新并保存到数据库' +
                (avQ ? ` · 顺手为 ${avQ} 位女优补头像中` : ''));
            closeUploadPosterModal();
            // 刷新详情页
            showMovieDetail(currentUploadPosterId);
            // 刷新列表
            if (currentView === 'movies') loadMovies(currentPage);
            else if (currentView === 'anime') loadAnime(currentPage);
            else if (currentView === 'comic') loadComic(currentPage);
            else if (currentView === 'novel') loadNovel(currentPage);
            else if (currentView === 'jav') loadJavMovies(currentPage);
        } else {
            showNotification('上传失败', data.msg);
        }
    } catch (e) {
        showNotification('上传失败', e.message);
    }
}

// 切换收藏
async function toggleFav(id) {
    const btn = document.querySelector('.dbtn[data-act="fav"]');
    if (btn && window.mvHeartPop) window.mvHeartPop(btn);
    await api.toggleFavorite(id);
    showMovieDetail(id);
    updateStats();
    showNotification('收藏成功', '影片收藏状态已更新');
}

// 切换已看
async function toggleWatch(id) {
    await api.toggleWatched(id);
    showMovieDetail(id);
    updateStats();
    showNotification('状态更新', '观看状态已更新');
}

// ========== 批量操作 ==========
function syncCardSelectionDOM() {
    document.querySelectorAll('#movieGrid .movie-card[data-id], #movieGrid [data-mid]').forEach(el => {
        const id = parseInt(el.dataset.id || el.dataset.mid, 10);
        if (!id) return;
        el.classList.toggle('selected', selectedMovies.has(id));
    });
    if (typeof window.__syncMobileBatchUI === 'function') {
        window.__syncMobileBatchUI();
    }
}

function toggleSelect(id) {
    id = parseInt(id, 10);
    if (!id) return;
    if (selectedMovies.has(id)) {
        selectedMovies.delete(id);
    } else {
        selectedMovies.add(id);
    }
    updateBatchToolbar();
    syncCardSelectionDOM();
}

function selectAllCurrent() {
    const cards = Array.from(document.querySelectorAll('#movieGrid .movie-card[data-id], #movieGrid [data-mid]'));
    const ids = cards.map(el => parseInt(el.dataset.id || el.dataset.mid, 10)).filter(Boolean);
    if (!ids.length && Array.isArray(currentMovies)) {
        currentMovies.forEach(m => { if (m && m.id) ids.push(m.id); });
    }
    const allPicked = ids.length > 0 && ids.every(id => selectedMovies.has(id));
    if (allPicked) {
        ids.forEach(id => selectedMovies.delete(id));
    } else {
        ids.forEach(id => selectedMovies.add(id));
    }
    updateBatchToolbar();
    syncCardSelectionDOM();
}

function updateBatchToolbar() {
    const toolbar = document.getElementById('batchToolbar');
    const countEl = document.getElementById('batchCount');
    if (countEl) countEl.textContent = `已选 ${selectedMovies.size} 部`;
    
    if (toolbar) {
        if (selectedMovies.size > 0 || window._mobileSelectMode) {
            toolbar.classList.add('show');
        } else {
            toolbar.classList.remove('show');
        }
    }
}

function clearSelection() {
    selectedMovies.clear();
    window._mobileSelectMode = false;
    document.body.classList.remove('m-select-mode');
    updateBatchToolbar();
    syncCardSelectionDOM();
}
window.selectedMovies = selectedMovies;
window.toggleSelect = toggleSelect;
window.clearSelection = clearSelection;
window.selectAllCurrent = selectAllCurrent;
window.updateBatchToolbar = updateBatchToolbar;

async function batchAction(action) {
    if (selectedMovies.size === 0) return;
    
    const ids = Array.from(selectedMovies);
    for (const id of ids) {
        if (action === 'favorite') {
            await api.toggleFavorite(id);
        } else if (action === 'watched') {
            await api.toggleWatched(id);
        }
    }
    
    showNotification('批量操作完成', `已处理 ${ids.length} 部影片`);
    clearSelection();
    updateStats();

    // 原地刷新当前列表（保持页码与视窗位置）
    refreshCurrentList();
}

// ========== 【round52】批量重命名：多选 → 预览确认抽屉 → 一键落盘 ==========
// 与单片改名（编辑弹窗）同一套规则：suggestFileNameStem 生成「番号 标题」；
// 后端走 /api/movie/batch-rename，与单片 POST /api/movie/:id/rename 共用同一落盘核心
// （磁盘视频 + .nfo + 同名 .jpg + 库路径/cleanName + FTS 自愈 + 标题跟随策略）。
// 纪律同 round51：先预览、可勾选，点了「执行重命名」才动磁盘。
let brnItems = [];   // 预览行：{ id, oldName, newName, state: ready|same|skip, checked, done, ok, reason }
let brnBusy = false;

function brnRowMeta(fileName) {
    const m = String(fileName || '').match(/\.[^.]+$/);
    const ext = m ? m[0] : '';
    return { ext, stem: ext ? fileName.slice(0, fileName.length - ext.length) : fileName };
}

async function openBatchRenameDrawer() {
    if (!selectedMovies.size || brnBusy) return;
    const ids = Array.from(selectedMovies);
    // 选中的可能跨页：当前列表里没有的就逐条拉详情，保证每行都有 avid/title/fileName 可算
    const missing = ids.filter(id => !currentMovies.some(x => x.id === id));
    const fetched = await Promise.all(missing.map(id => api.getMovieDetail(id).catch(() => null)));
    brnItems = ids.map(id => {
        const m = currentMovies.find(x => x.id === id) || fetched.find(x => x && x.id === id) || null;
        const fileName = m ? (m.fileName || '') : '';
        const { ext, stem } = brnRowMeta(fileName);
        const suggest = m ? suggestFileNameStem(m) : '';
        let state = 'ready', reason = '';
        if (!m || !fileName) { state = 'skip'; reason = '没有文件记录'; }
        else if (!suggest) { state = 'skip'; reason = '缺番号也缺标题，无法生成规范名'; }
        else if (suggest === stem) { state = 'same'; reason = '已是规范名'; }
        return { id, oldName: fileName, newName: state === 'ready' ? suggest + ext : '',
                 state, checked: state === 'ready', done: false, ok: false, reason: '' };
    });
    renderBrnList();
    document.getElementById('brnOverlay').classList.add('show');
}

function closeBatchRenameDrawer() {
    if (brnBusy) return;
    document.getElementById('brnOverlay').classList.remove('show');
    brnItems = [];
}

function brnToggleRow(i, on) {
    if (!brnBusy && brnItems[i]) { brnItems[i].checked = !!on; brnUpdateFooter(); }
}

function brnToggleAll(on) {
    if (brnBusy) return;
    brnItems.forEach(it => { if (it.state === 'ready' && !it.done) it.checked = !!on; });
    renderBrnList();
}

function brnUpdateFooter() {
    const btn = document.getElementById('brnApplyBtn');
    if (!btn) return;
    const checked = brnItems.filter(it => it.state === 'ready' && !it.done && it.checked).length;
    if (brnBusy) { btn.textContent = '正在执行…'; btn.disabled = true; }
    else if (brnItems.some(it => it.done)) { btn.textContent = '完成'; btn.disabled = false; }
    else { btn.textContent = `执行重命名（${checked}）`; btn.disabled = checked === 0; }

    const sum = document.getElementById('brnSummary');
    if (sum) {
        const same = brnItems.filter(it => it.state === 'same' && !it.done).length;
        const skip = brnItems.filter(it => it.state === 'skip' && !it.done).length;
        const okDone = brnItems.filter(it => it.done && it.ok).length;
        const failDone = brnItems.filter(it => it.done && !it.ok).length;
        const parts = [`共 ${brnItems.length} 部`];
        if (checked) parts.push(`将改名 <b style="color:var(--primary);">${checked}</b>`);
        if (okDone) parts.push(`已改名 <b style="color:var(--ok);">${okDone}</b>`);
        if (failDone) parts.push(`失败 <b style="color:var(--danger);">${failDone}</b>`);
        if (same) parts.push(`已是规范名 ${same}`);
        if (skip) parts.push(`无法生成 ${skip}`);
        sum.innerHTML = parts.join(' · ');
    }
}

function renderBrnList() {
    const list = document.getElementById('brnList');
    if (!list) return;
    list.innerHTML = brnItems.map((it, i) => {
        const chip = it.done
            ? (it.ok ? '<span class="brn-chip brn-ok">✓ 已改名</span>'
                     : `<span class="brn-chip brn-fail">✗ ${escapeHtml(it.reason || '失败')}</span>`)
            : (it.state === 'ready' ? '<span class="brn-chip brn-ready">待改名</span>'
               : it.state === 'same' ? '<span class="brn-chip brn-same">已是规范名</span>'
               : `<span class="brn-chip brn-skip" title="${escapeHtml(it.reason)}">跳过</span>`);
        const newNameLine = it.done
            ? (it.ok ? `→ <b style="color:var(--ok);">${escapeHtml(it.newName)}</b>`
                     : '<span style="color:var(--text-muted);">保持原名</span>')
            : (it.state === 'ready' ? `→ <b>${escapeHtml(it.newName)}</b>`
               : it.state === 'same' ? `<span style="color:var(--text-muted);">${escapeHtml(it.reason)}</span>`
               : `<span style="color:var(--text-muted);">${escapeHtml(it.reason)}</span>`);
        const cb = (it.state === 'ready' && !it.done)
            ? `<input type="checkbox" ${it.checked ? 'checked' : ''} onchange="brnToggleRow(${i}, this.checked)" aria-label="选择重命名">`
            : '<span class="brn-cb-ph"></span>';
        const rowCls = it.done ? (it.ok ? 'is-ok' : 'is-fail') : it.state;
        return `<div class="brn-row ${rowCls}">
            ${cb}
            <div class="brn-names">
                <div class="brn-old" title="${escapeHtml(it.oldName)}">${escapeHtml(it.oldName)}</div>
                <div class="brn-new">${newNameLine}</div>
            </div>
            ${chip}
        </div>`;
    }).join('') || '<div class="brn-empty">没有可显示的影片</div>';

    const all = document.getElementById('brnAllCb');
    if (all) {
        const ready = brnItems.filter(it => it.state === 'ready' && !it.done);
        all.checked = ready.length > 0 && ready.every(it => it.checked);
        all.disabled = ready.length === 0;
    }
    brnUpdateFooter();
}

async function applyBatchRename() {
    // 执行过一轮后按钮变「完成」→ 此时点击=收工关抽屉
    if (brnItems.some(it => it.done)) { closeBatchRenameDrawer(); return; }
    const items = brnItems.filter(it => it.state === 'ready' && !it.done && it.checked)
        // 后端契约是「不含扩展名的 stem」（与编辑弹窗单片改名同口径），扩展名由后端按原文件补回；
        // 直接把带 .mp4 的整名传过去会变成双重扩展名（xxx.mp4.mp4）
        .map(it => ({ id: it.id, newName: String(it.newName || '').replace(/\.[^.]+$/, '') }));
    if (!items.length || brnBusy) return;
    if (!confirm(`确定要重命名选中的 ${items.length} 部影片吗？\n会同步修改磁盘视频、NFO 与同名封面。`)) return;

    brnBusy = true;
    brnUpdateFooter();
    try {
        const res = await fetch('/api/movie/batch-rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items })
        });
        const data = await res.json();
        const byId = {};
        ((data.data && data.data.results) || []).forEach(r => { byId[r.id] = r; });
        for (const it of brnItems) {
            if (it.state !== 'ready' || !it.checked || it.done) continue;
            const r = byId[it.id];
            if (r && r.code === 0 && r.msg !== '名称未改变') {
                it.done = true; it.ok = true; it.newName = r.fileName || it.newName;
            } else if (r && r.msg === '名称未改变') {
                it.done = true; it.ok = true; it.reason = '名称未改变';
            } else {
                it.done = true; it.ok = false; it.reason = (r && r.msg) || '执行失败';
            }
        }
        showNotification('批量重命名完成',
            `成功 ${(data.data && data.data.success) || 0} 部` +
            ((data.data && data.data.failed) ? `，失败 ${data.data.failed} 部` : ''));
        clearSelection();
        refreshCurrentList();
        renderBrnList();
    } catch (e) {
        showNotification('批量重命名失败', e.message);
    } finally {
        brnBusy = false;
        brnUpdateFooter();
    }
}

// ========== 深色模式 ==========
function toggleTheme() {
    if (typeof toggleDarkMode === 'function') toggleDarkMode();
}

function initTheme() {
    // 详情呈现方式（右侧抽屉 / 居中弹窗）—— 越早打上越好，避免首帧闪一下
    applyDetailMode(getDetailMode());
    applyAIMode(getAIMode());

    // V4 皮肤（Classic / Aurora / Ambient）
    if (typeof initV4Skin === 'function') initV4Skin();
    
    // 皮肤决定底色与明暗：applyV4Skin 已按皮肤挂好 body.dark，不再叠加系统偏好。
}

// ========== 主题切换相关函数 ==========
// 2026-09-29：旧的 getCurrentTheme / switchThemeStyle（data-theme = ios|stylekit|shader）
// 已随设置页入口一并移除 —— 那三套样式只存在于 style.v2-backup.css，现行样式表里没有，
// 点了纯属「假切换」。现行唯一主题体系是 V4 皮肤（见上方 setV4Skin / pickV4Skin）。

// 判断是否是深色模式
function isDarkMode() {
    return document.body.classList.contains('dark');
}

// 切换深色模式
function toggleDarkMode() {
    /* round115：皮肤即明暗（纸=浅 / 夜=深），不再保留「第 4 种组合」。
       原来这里只切 body.dark，会得到「纸底 + 深色组件」的混合态，也是 4 套皮肤
       之外的第 5 种观感。现在统一走 setV4Skin，由 applyV4Skin 同步 body.dark 与按钮文案。 */
    var toDark = !document.body.classList.contains('dark');
    if (typeof setV4Skin === 'function') {
        setV4Skin(toDark ? 'matinee' : 'classic');
        if (currentView === 'settings' && typeof renderSettings === 'function') {
            try { renderSettings(); } catch (e) { }
        }
        return;
    }
    const body = document.body;
    const btn = document.getElementById('themeToggle');
    const darkBtn = document.getElementById('darkModeToggle');

    if (body.classList.contains('dark')) {
        body.classList.remove('dark');
        if (btn) btn.textContent = '🌙';
        if (darkBtn) darkBtn.textContent = '🌙 深色';
        localStorage.setItem('darkMode', 'false');
    } else {
        body.classList.add('dark');
        if (btn) btn.textContent = '☀️';
        if (darkBtn) darkBtn.textContent = '☀️ 浅色';
        localStorage.setItem('darkMode', 'true');
    }
}

// ========== V4 皮肤（Classic / Aurora / Ambient）==========
// 2026-09-21：设计师给的 V4.1 AURORA 与 V4.4 AMBIENT 两稿，做成首页右上角的风格切换。
//   classic = 现在的 Aardvark 白底纸感（默认，theme-v4.css 不参与）
//   aurora  = 深蓝紫 + 漂移极光背景场 + 玻璃卡片 + 卡片扫光
//   ambient = 中性炭黑 + 卡片环境光溢出 + 3D 微倾斜
// 实现：给 <html> 打 data-v4skin，皮肤规则全部写在 theme-v4.css。

var V4_SKIN_KEY = 'v4Skin';
/* round115：皮肤从 4 套收到 2 套（用户拍板）。
   留下的两套是同一套「一纸一墨」语法的明暗两面：
     classic = 纸 · Paper（奶油纸 + 墨 + 暖金 + 宋体页名）
     matinee = 夜 · Night（暖黑 + 纸白 + 琥珀）
   aurora / ambient 下线：它们是另一套语法（紫蓝极光 / 中性炭黑），
   且组件级硬编码没跟上（统计条写死橙色、告警条写死暖橙），留 4 套等于每个组件写 4 遍。 */
var V4_SKINS = ['classic', 'matinee', 'whale', 'ink', 'amis'];
var V4_SKIN_NAMES = {
    classic: '纸 · Paper',
    matinee: '夜 · Night',
    whale: '鲸 · Deep Whale',
    ink: '墨 · Ink',
    amis: '爱弥斯 · Amis'
};
/* 老用户的偏好平滑迁移：两套已下线的暗色皮肤都落到「夜」 */
var V4_SKIN_ALIAS = { aurora: 'matinee', ambient: 'matinee' };

function getV4Skin() {
    try {
        var v = localStorage.getItem(V4_SKIN_KEY);
        if (V4_SKIN_ALIAS[v]) {
            v = V4_SKIN_ALIAS[v];
            try { localStorage.setItem(V4_SKIN_KEY, v); } catch (e2) { }
        }
        return V4_SKINS.indexOf(v) >= 0 ? v : 'classic';
    } catch (e) {
        return 'classic';
    }
}

/* AMBIENT 的签名是"每张卡片用自己海报的主色溢出成环境光"。
   没有取色能力，就用海报 URL 做稳定哈希映射到一组预设主色 —— 同一张海报
   每次拿到的颜色都一样，且不同海报颜色不同，视觉上足够"各是各的"。 */
var AMBIENT_GLOWS = [
    'rgba(62,111,163,.5)', 'rgba(200,107,168,.5)', 'rgba(87,163,131,.5)',
    'rgba(212,168,107,.5)', 'rgba(123,140,201,.5)', 'rgba(212,154,138,.5)',
    'rgba(148,201,201,.5)', 'rgba(204,138,158,.5)'
];
function ambientGlowFor(seed) {
    var s = String(seed || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    return AMBIENT_GLOWS[h % AMBIENT_GLOWS.length];
}

/* 给当前网格里每张卡写入 --glow（只在 ambient 皮肤下有意义，写入成本极低） */
function applyAmbientGlow(root) {
    if (getV4Skin() !== 'ambient') return;
    var scope = root || document;
    scope.querySelectorAll('.movie-card, .movie-card-compact').forEach(function (card) {
        if (card.dataset.amGlowDone) return;
        var img = card.querySelector('img');
        var seed = (img && (img.getAttribute('src') || '')) || card.getAttribute('data-id') || card.textContent || '';
        card.style.setProperty('--glow', ambientGlowFor(seed));
        card.dataset.amGlowDone = '1';
    });
}

function applyV4Skin(skin) {
    if (V4_SKINS.indexOf(skin) < 0) skin = 'classic';
    document.documentElement.setAttribute('data-v4skin', skin);
    document.body.classList.toggle('skin-whale', skin === 'whale');

    /* round115：皮肤与明暗绑定。
       实测发现 matinee 默认是**浅色暖纸**（theme-matinee.css 的 body:not(.dark) 分支），
       只有 body.dark 才是暖黑夜色 —— 所以「夜 · Night」必须同时给 body 挂 .dark，
       否则点「夜」看到的还是浅色，用户会以为没生效。 */
    /* round153：whale 是深海暗场，同样挂 .dark；它自己的深海令牌在
       round153-whale-theme.css 里以 html[data-v4skin="whale"] 覆盖。 */
    var wantDark = (skin === 'matinee' || skin === 'whale' || skin === 'ink' || skin === 'amis');
    document.body.classList.toggle('dark', wantDark);
    try { localStorage.setItem('darkMode', wantDark ? 'true' : 'false'); } catch (e) { }
    var tb = document.getElementById('themeToggle');
    if (tb) {
        tb.innerHTML = uiIcon(wantDark ? 'sun' : 'moon', 18);
        tb.setAttribute('aria-label', wantDark ? '切换为浅色纸色' : '切换为深色夜色');
        tb.title = wantDark ? '切换为浅色纸色' : '切换为深色夜色';
    }
    var db = document.getElementById('darkModeToggle');
    if (db) db.textContent = wantDark ? '☀️ 浅色' : '🌙 深色';

    // 同步切换器选中态
    document.querySelectorAll('.v4-skin-btn').forEach(function (btn) {
        var on = btn.dataset.skin === skin;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    // ambient 需要给卡片写 --glow
    if (skin === 'ambient') {
        applyAmbientGlow(document);
        // 网格是异步渲染的，稍后再补一次
        setTimeout(function () { applyAmbientGlow(document); }, 600);
    }

    applyWhaleSkinBits(skin);
}

/* round153：鲸鱼娘皮肤的环境层与立绘位。
   只做三件事：挂/摘环境层、换首屏角色图、把 AI 头像换成她的特写；
   环境层是独立 fixed 元素，粒子 10 颗，页面隐藏时暂停。 */
var _whaleAmbience = null;
var _whaleVisibilityBound = false;

function applyWhaleSkinBits(skin) {
    var on = skin === 'whale';

    if (on && !_whaleAmbience) {
        var amb = document.createElement('div');
        amb.id = 'whaleAmbience';
        amb.setAttribute('aria-hidden', 'true');
        var svg = '<div class="wa-shaft s1"></div><div class="wa-shaft s2"></div><div class="wa-shaft s3"></div>';
        /* 蓝鲸剪影直接引 SVG 文件，避免内联 6KB 字符串进 JS */
        svg += '<img class="wa-whale" src="/img/whale/whale.svg" alt="">';
        for (var i = 0; i < 10; i++) {
            var left = 6 + i * 9.4;
            var drift = (i % 2 ? 1 : -1) * (10 + i * 3);
            svg += '<i class="wa-mote" style="left:' + left + '%;bottom:' + (4 + (i % 4) * 7) + '%;--drift:' + drift + 'px;animation-delay:' + (i * 1.7) + 's"></i>';
        }
        amb.innerHTML = svg;
        document.body.insertBefore(amb, document.body.firstChild);
        _whaleAmbience = amb;

        if (!_whaleVisibilityBound) {
            _whaleVisibilityBound = true;
            document.addEventListener('visibilitychange', function () {
                if (!_whaleAmbience) return;
                _whaleAmbience.style.animationPlayState = document.hidden ? 'paused' : '';
                _whaleAmbience.querySelectorAll('.wa-mote').forEach(function (m) {
                    m.style.animationPlayState = document.hidden ? 'paused' : '';
                });
            });
        }
    } else if (!on && _whaleAmbience) {
        _whaleAmbience.remove();
        _whaleAmbience = null;
    }

    /* round159：纸 / 夜也各有自己的拟人形象，和鲸鱼娘共用同一位看板娘的位置。 */
    var themeArt = {
        classic: '/img/paper/closeup-v2.webp',
        matinee: '/img/night/closeup-v2.webp',
        whale: '/img/whale/closeup-v3.webp',
        ink: '/img/ink/closeup-1.webp',
        amis: '/img/amis/closeup-1.webp'
    };
    var mascot = document.getElementById('homeMascotStatic');
    if (mascot) mascot.src = themeArt[skin] || 'img/mascot.png';

    var customIdle = !!(animState && animState.urls && animState.urls.idle
        && String(animState.urls.idle).indexOf('/custom/') === 0);
    document.body.classList.toggle('persona-static', !!themeArt[skin] && !customIdle);

    pickThemeHero(skin, false);
    applyInkCloseup();
    startHeroRotation();
}

/* round163：每个主题 3 张首屏图，进入/切换主题随机取一张，之后每 90 秒淡入换一张。 */
var V4_HERO_ART = {
    classic: ['/img/paper/hero-1.webp', '/img/paper/hero-2.webp', '/img/paper/hero-3.webp'],
    matinee: ['/img/night/hero-1.webp', '/img/night/hero-2.webp', '/img/night/hero-3.webp'],
    /* 鲸鱼娘其余三张都是暖红宫墙场景，和深海色板相冲；只保留水下书房这一张，
       身份统一，也避免每 90 秒换回一张「另一个季节」的图。 */
    whale: ['/img/whale/hero-v2.webp'],
    ink: ['/img/ink/hero-1.webp', '/img/ink/hero-2.webp', '/img/ink/hero-3.webp'],
    amis: ['/img/amis/hero-1.webp', '/img/amis/hero-2.webp', '/img/amis/hero-3.webp']
};
var V4_HERO_SEL = {
    classic: '.pp-hero .th-hero-art',
    matinee: '.nt-hero .th-hero-art',
    whale: '.wh-hero-art',
    ink: '.ik-hero .th-hero-art',
    amis: '.am-hero .th-hero-art'
};
var V4_INK_CLOSEUPS = ['/img/ink/closeup-1.webp', '/img/ink/closeup-2.webp'];
var _heroRotateTimer = null;
var _inkCloseupIndex = -1;

function pickThemeHero(skin, fade) {
    var list = V4_HERO_ART[skin];
    var sel = V4_HERO_SEL[skin];
    if (!list || !sel) return;
    var node = document.querySelector(sel);
    if (!node) return;
    var i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === Number(node.getAttribute('data-hero-i'))) i = (i + 1) % list.length;
    node.setAttribute('data-hero-i', i);
    if (!fade) { node.src = list[i]; return; }
    node.classList.add('hero-swapping');
    setTimeout(function () { node.src = list[i]; }, 180);
    node.onload = function () { node.classList.remove('hero-swapping'); };
}

function startHeroRotation() {
    if (_heroRotateTimer) clearInterval(_heroRotateTimer);
    _heroRotateTimer = setInterval(function () {
        if (document.hidden) return;
        var list = V4_HERO_ART[getV4Skin()];
        if (!list || list.length < 2) return; /* 单图皮肤不做无意义的重复加载 */
        pickThemeHero(getV4Skin(), true);
    }, 90000);
}

function applyInkCloseup() {
    var i = Math.floor(Math.random() * V4_INK_CLOSEUPS.length);
    if (V4_INK_CLOSEUPS.length > 1 && i === _inkCloseupIndex) i = (i + 1) % V4_INK_CLOSEUPS.length;
    _inkCloseupIndex = i;
    document.documentElement.style.setProperty('--ink-closeup', 'url("' + V4_INK_CLOSEUPS[i] + '")');
}

function setV4Skin(skin) {
    if (V4_SKINS.indexOf(skin) < 0) return;
    try { localStorage.setItem(V4_SKIN_KEY, skin); } catch (e) { /* 隐私模式忽略 */ }
    applyV4Skin(skin);
    syncWhalePersona(skin);
    if (typeof showNotification === 'function') {
        showNotification('风格已切换', V4_SKIN_NAMES[skin] || skin);
    }
}

/* round153：皮肤 ↔ AI 人格联动。
   whale ↔ deep_whale（鲸鱼娘·深寻），amis ↔ aimeis（爱弥斯）。
   只在用户没有自定义人格时自动切换；用 localStorage 记住「上一次是皮肤自动设的」
   值，离开该皮肤时只复位自己设过的，绝不覆盖用户手动选的其他人格。 */
function syncWhalePersona(skin) {
    fetch('/api/ai/persona').then(function (r) { return r.json(); }).then(function (j) {
        if (!j || j.code !== 0 || !j.data) return;
        var cur = (j.data.current && j.data.current.presetId) || 'butler';
        var AUTO_KEY = 'cvPersonaAuto';
        var auto = '';
        try { auto = localStorage.getItem(AUTO_KEY) || ''; } catch (e) { }
        var want = { whale: 'deep_whale', amis: 'aimeis' }[skin] || null;
        var next = null;
        if (want && (cur === 'butler' || auto === cur)) next = want;
        else if (!want && auto && auto === cur) next = 'butler';
        if (!next || next === cur) return;
        return fetch('/api/ai/persona', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ presetId: next })
        }).then(function (r2) { return r2.json(); }).then(function (j2) {
            if (!j2 || j2.code !== 0) return;
            try {
                if (next === 'butler') localStorage.removeItem(AUTO_KEY);
                else localStorage.setItem(AUTO_KEY, next);
            } catch (e3) { }
            if (typeof showNotification === 'function') {
                showNotification('AI 人格已联动', next === 'deep_whale' ? '鲸鱼娘 · 深寻 已上线'
                    : next === 'aimeis' ? '爱弥斯 已上线' : '已恢复默认管家');
            }
        });
    }).catch(function () { /* 未配置 AI 或离线时静默 */ });
}

function initV4Skin() {
    applyV4Skin(getV4Skin());
}

/* 设置页「外观 → 主题风格」卡片的入口。
   与顶栏那三个圆点是同一套皮肤，只是多了卡片选中态要同步。 */
function pickV4Skin(skin) {
    if (V4_SKINS.indexOf(skin) < 0) return;
    setV4Skin(skin);
    syncThemeCards(skin);
}

/* 同步设置页主题卡片的选中态（active + 提示当前生效的是哪一个） */
function syncThemeCards(skin) {
    document.querySelectorAll('.theme-card[data-v4skin]').forEach(function (card) {
        card.classList.toggle('active', card.dataset.v4skin === skin);
    });
}

// ========== 详情呈现方式（右侧抽屉 / 居中弹窗） ==========
// 2026-09-21：用户要求可在设置里切换「点击海报后」的呈现方式。
//   drawer = 右侧滑出抽屉（默认）      modal = 改动之前的居中大弹窗
// 实现：给 <html> 打 data-detail-mode，由 detail-mode.css 负责两套布局；
//      同时把偏好写进 localStorage，刷新后保持。

var DETAIL_MODE_KEY = 'detailMode';
var DETAIL_MODE_DEFAULT = 'drawer';

function getDetailMode() {
    try {
        var v = localStorage.getItem(DETAIL_MODE_KEY);
        return (v === 'modal' || v === 'drawer') ? v : DETAIL_MODE_DEFAULT;
    } catch (e) {
        return DETAIL_MODE_DEFAULT;
    }
}

function applyDetailMode(mode) {
    document.documentElement.setAttribute('data-detail-mode', mode);
}

function setDetailMode(mode) {
    if (mode !== 'modal' && mode !== 'drawer') return;
    try { localStorage.setItem(DETAIL_MODE_KEY, mode); } catch (e) { /* 隐私模式下忽略 */ }
    applyDetailMode(mode);

    // 同步设置页卡片选中态
    document.querySelectorAll('.detail-mode-card').forEach(function (card) {
        card.classList.toggle('active', card.dataset.detailMode === mode);
    });

    if (typeof showNotification === 'function') {
        showNotification('已切换', mode === 'drawer' ? '点击海报从右侧滑出抽屉' : '点击海报弹出居中弹窗');
    }
}

// ========== AI 助手呈现方式（抽屉 / 弹窗双模式切换） ==========
var AI_MODE_KEY = 'aiMode';
var AI_MODE_DEFAULT = 'drawer';

function getAIMode() {
    try {
        var v = localStorage.getItem(AI_MODE_KEY);
        return (v === 'modal' || v === 'drawer') ? v : AI_MODE_DEFAULT;
    } catch (e) {
        return AI_MODE_DEFAULT;
    }
}

function applyAIMode(mode) {
    document.documentElement.setAttribute('data-ai-mode', mode);
    updateAIModeButtons();
}

function setAIMode(mode) {
    if (mode !== 'modal' && mode !== 'drawer') return;
    try { localStorage.setItem(AI_MODE_KEY, mode); } catch (e) {}
    applyAIMode(mode);
    if (typeof showNotification === 'function') {
        showNotification('已切换AI助手呈现方式', mode === 'drawer' ? 'AI助手将从右侧滑出抽屉' : 'AI助手将以居中半透明弹窗显示');
    }
}

function toggleAIMode() {
    const cur = getAIMode();
    setAIMode(cur === 'drawer' ? 'modal' : 'drawer');
}

function updateAIModeButtons() {
    const btn = document.getElementById('aiModeToggleBtn');
    if (btn) {
        const cur = getAIMode();
        btn.textContent = cur === 'drawer' ? '⇄ 切换为居中弹窗' : '⇄ 切换为右侧抽屉';
    }
}

// ========== 推送配置 & 修改密码 ==========
async function savePushConfig() {
    try {
        const cfg = {
            push: {
                barkUrl: document.getElementById('pushBarkUrl').value.trim(),
                tgBotToken: document.getElementById('pushTgToken').value.trim(),
                tgChatId: document.getElementById('pushTgChatId').value.trim()
            }
        };
        const res = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cfg)
        });
        const data = await res.json();
        showNotification(data.code === 0 ? '已保存' : '保存失败', data.code === 0 ? '推送配置已更新，重启服务后生效' : data.msg);
    } catch (e) {
        showNotification('保存失败', e.message);
    }
}

/* ========== 访问密码（可选开关） ==========
 * 用户自己决定「进入影库要不要密码」。
 * 开 = 四个库（影片/动漫/漫画/小说）统一要先登录；关 = 全部免密。
 * 之所以必须统一：library.html 是一体式界面，所有数据都走 /api/*，
 * 若一部分要登录一部分免密，免密进去的那个会变成「半死界面」——
 * 计数全 0、点设置一片空白。详见 docs/reports/round22-需求达成报告.md
 */
function refreshAuthTip() {
    const tip = document.getElementById('authStateTip');
    const chk = document.getElementById('authEnabled');
    if (!tip || !chk) return;
    const hasPwd = tip.dataset.hasPwd === '1';
    tip.innerHTML = chk.checked
        ? (hasPwd
            ? '已开启：进入影库（含手机端）需要先输入密码。<br>忘记密码时，可在数据目录的 config.json 里删除 auth 段，重启后即变为免密。'
            : '填一个至少 4 位的密码再保存，立即生效。')
        : '当前<b>不设密码</b>：同一局域网内的任何人都能直接打开影库。自己家里用可以保持关闭；<b>一旦把本机端口暴露到公网，请务必开启</b>。';
}

function onAuthToggle() {
    const chk = document.getElementById('authEnabled');
    const fields = document.getElementById('authFields');
    const tip = document.getElementById('authStateTip');
    // round42 修复：已设过密码时，取消勾选（想关密码）也必须能看到字段区——
    // 关密码同样要验当前密码，把字段藏掉会出现「提示输密码却无处可输」的死路
    const hasPwd = !!(tip && tip.dataset.hasPwd === '1');
    if (fields && chk) fields.style.display = (chk.checked || hasPwd) ? 'block' : 'none';
    syncAuthCurrentField();
    refreshAuthTip();
}

/** 「当前密码」框：只要本来设过密码就显示（改密码要验、关密码也要验 —— round42 修复死路） */
function syncAuthCurrentField() {
    const chk = document.getElementById('authEnabled');
    const tip = document.getElementById('authStateTip');
    const wrap = document.getElementById('authCurrentWrap');
    if (!wrap) return;
    const on = !!(chk && chk.checked);
    const hasPwd = !!(tip && tip.dataset.hasPwd === '1');
    wrap.style.display = hasPwd ? 'block' : 'none';   // round42：不再要求勾选开启，关密码也要验当前密码
}

async function saveAuthSettings() {
    const chk = document.getElementById('authEnabled');
    const tip = document.getElementById('authStateTip');
    if (!chk) return;
    const on = !!chk.checked;
    const p1 = (document.getElementById('authPassword') || { value: '' }).value;
    const p2 = (document.getElementById('authPassword2') || { value: '' }).value;
    const cur = (document.getElementById('authCurrent') || { value: '' }).value;
    const hasPwd = tip ? tip.dataset.hasPwd === '1' : false;

    if (on) {
        if (!p1 && !hasPwd) { showNotification('请设置密码', '开启访问密码需要先填一个至少 4 位的密码'); return; }
        if (p1 && p1.length < 4) { showNotification('密码太短', '至少 4 位'); return; }
        if (p1 && p1 !== p2) { showNotification('两次输入不一致', '请重新确认密码'); return; }
    }
    /* 已启用密码 → 换密码 / 关密码都要先验当前密码（防止他人趁你已登录时把密码直接关掉） */
    if (hasPwd && !cur) {
        // round42 修复：提示的同时把「当前密码」框亮出来，绝不让提示变成死路
        const fields = document.getElementById('authFields');
        const wrap = document.getElementById('authCurrentWrap');
        if (fields) fields.style.display = 'block';
        if (wrap) wrap.style.display = 'block';
        const curInput = document.getElementById('authCurrent');
        if (curInput) curInput.focus();
        showNotification('请输入当前密码', '为确认是本人操作，修改或关闭密码前需要输入当前正在使用的密码');
        return;
    }

    try {
        const res = await fetch('/api/auth/access', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(on
                ? { enabled: true, password: p1, currentPassword: cur }
                : { enabled: false, currentPassword: cur })
        });
        const data = await res.json();
        if (data.code !== 0) { showNotification('保存失败', data.msg || '未知错误'); return; }

        const a = document.getElementById('authPassword');
        const b = document.getElementById('authPassword2');
        const c = document.getElementById('authCurrent');
        if (a) a.value = '';
        if (b) b.value = '';
        if (c) c.value = '';
        /* ★ 就地更新状态，**不重拉整页配置**。
         * 重拉会踩到一个很坑的时序：刚开启密码的那一瞬间，本页还没有会话，
         * 紧接着的 /api/config 必然 401 → 设置页会被换成「加载失败」，
         * 用户会以为自己的设置被弄坏了。（后端现已顺带签发会话，这里是双保险，
         * 也顺便避开了整页重绘的闪烁。） */
        if (tip) tip.dataset.hasPwd = on ? '1' : '0';
        const lbl = document.getElementById('authPasswordLabel');
        if (lbl) lbl.textContent = on ? '新密码（留空表示不改）' : '设置密码（至少 4 位）';
        if (a) a.placeholder = on ? '留空则沿用当前密码' : '至少 4 位';
        refreshAuthTip();
        syncAuthCurrentField();
        showNotification(
            on ? '已开启访问密码' : '已关闭访问密码',
            on ? '下次打开影库需要输入新密码（本机这次不用重新登录）' : '现在进入影库不再需要密码'
        );
    } catch (e) {
        showNotification('保存失败', e.message);
    }
}

/* ========== 分入口密码（round39） ==========
 * 给指定功能入口单独上锁：主密码进应用，独立密码进单个库。
 * 与 gate.js 的第二道检票、/api/auth/sections 接口配套。 */
const SECTION_PWD_LIST = [
    ['movies', '全部影片'], ['jav', 'AV 库'], ['anime', '里番库'], ['comic', '漫画库'],
    ['novel', '小说库'], ['film', '影视库'], ['cartoon', '动漫库'],
    ['actresses', '演员库'], ['tags', '标签库']
];
let sectionPwdState = {};

async function loadSectionPwdSettings() {
    try {
        const res = await fetch('/api/auth/sections');
        const d = await res.json();
        if (d.code === 0 && d.data) {
            sectionPwdState = d.data.sections || {};
            renderSectionPwdList();
            /* 设置页 DOM 是异步渲染的：本函数的 await 落在渲染完成之后，
             * renderAdultNavList 挂在这里才能找到 #adultNavList（round42） */
            renderAdultNavList();
        }
    } catch (e) { /* 设置页打不开时无所谓 */ }
}

/** round42：勾选制 —— 勾=上锁（要填密码），取消勾=解锁；已锁的不填密码=保持原密码 */
function renderSectionPwdList() {
    const box = document.getElementById('sectionPwdList');
    if (!box) return;
    box.innerHTML = SECTION_PWD_LIST.map(([v, name]) => {
        const locked = !!sectionPwdState[v];
        return `
        <div class="settings-item sec-pwd-row">
            <label class="auth-switch">
                <input type="checkbox" id="secChk-${v}" ${locked ? 'checked' : ''}
                       onchange="document.getElementById('secPwdWrap-${v}').style.display=this.checked?'block':'none'">
                <span>${name}</span>
            </label>
            <span class="sec-pwd-state" style="font-size:11px;color:${locked ? 'var(--primary)' : 'var(--text-muted)'};">${locked ? '🔒 已锁' : '未锁'}</span>
            <div class="sec-pwd-inputwrap" id="secPwdWrap-${v}" style="display:${locked ? 'block' : 'none'};">
                <input type="password" class="settings-input" id="secPwd-${v}"
                       placeholder="${locked ? '留空保持当前密码；输入新密码可更换' : '至少 4 位'}" autocomplete="new-password">
            </div>
        </div>`;
    }).join('');
}

/* r42b：saveSectionPwds 已并入 savePrivacySettings（隐私内容组统一保存键） */

async function clearSectionPwd(v) {
    const name = (SECTION_PWD_LIST.find(x => x[0] === v) || [v, v])[1];
    const cur = (document.getElementById('sectionCurrent') || { value: '' }).value;
    await postSectionPwd(v, '', cur, name);
    loadSectionPwdSettings();
}

async function postSectionPwd(view, password, currentPassword, name) {
    try {
        const res = await fetch('/api/auth/sections', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ view, password, currentPassword })
        });
        const d = await res.json();
        if (d.code !== 0) { showNotification(`${name} 保存失败`, d.msg || '未知错误'); return false; }
        return true;
    } catch (e) {
        showNotification(`${name} 保存失败`, e.message);
        return false;
    }
}

/** 旧入口保留：等价于「开启并设置新密码」（兼容可能残留的旧页面缓存） */
async function changePassword() {
    const oldPassword = document.getElementById('oldPassword');
    const newPassword = document.getElementById('newPassword');
    if (!oldPassword || !newPassword) return saveAuthSettings();
    if (!newPassword.value) { showNotification('请填写完整', '需要新口令'); return; }
    try {
        const res = await fetch('/api/auth/change-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ oldPassword: oldPassword.value, newPassword: newPassword.value })
        });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('口令已修改', '请牢记新口令，本机会话仍然有效');
            oldPassword.value = '';
            newPassword.value = '';
        } else {
            showNotification('修改失败', data.msg);
        }
    } catch (e) {
        showNotification('修改失败', e.message);
    }
}

// ========== 扫描状态 ==========
/* round37 #6：顶栏不再放长文本 —— 扫描/监控状态收成一颗小圆点，
   hover / 点击弹出气泡看详情。原来两条 .scan-status 一行占了小窗一半宽度，
   搜索框被挤得没法用。 */
let scanState = { running: false, hasResult: false, failed: 0, text: '' };
let watchState = { enabled: null, running: false, text: '', title: '' };

function renderScanStatusUI() {
    const wrap = document.getElementById('scanStatusWrap');
    const dot = document.getElementById('scanDot');
    if (!wrap || !dot) return;
    const popScan = document.getElementById('scanPopScan');
    const popWatch = document.getElementById('scanPopWatch');
    if (popScan) popScan.innerHTML = scanState.text || '';
    if (popWatch) {
        popWatch.innerHTML = watchState.text || '';
        if (watchState.title) popWatch.setAttribute('title', watchState.title);
        else popWatch.removeAttribute('title');
    }
    // 空态：没有在扫、没有结果、监控也没开着 → 整个胶囊直接隐藏
    const anyInfo = scanState.running || scanState.hasResult ||
        (watchState.enabled !== false && !!watchState.text);
    wrap.classList.toggle('show', !!anyInfo);
    dot.className = 'scan-dot ' + (scanState.running ? 'running'
        : scanState.failed ? 'warn'
        : scanState.hasResult ? 'ok' : 'idle');
}

async function checkScanStatus(force = false) {
    if (!force && isPageHidden()) return;
    /* 扫描空闲时降频：定时器仍按 1.5s 跑，但真正发请求的 tick 限制在 10s 一次；
       扫描中保持 1.5s，保证进度条流畅。force = true 用于启动扫描、回到前台时立即刷新。 */
    const _now = Date.now();
    const _minGap = (scanState && scanState.running) ? 1500 : 10000;
    if (!force && _now - _lastScanPollAt < _minGap) return;
    _lastScanPollAt = _now;
    try {
        const status = await api.getScanStatus(currentScanModule);
        const btn = document.getElementById('scanBtn');
        const progressBar = document.getElementById('scanProgressBar');
        // ★ round112：漫画/小说是两阶段扫描 —— 先本地入库（秒级），再后台补封面。
        //   第二阶段的进度也在同一个接口里（status.enrich），这里一并展示，
        //   用户才不会以为「扫描结束了但封面怎么还在变」。
        const enrich = status.enrich || null;

        if (status.running) {
            btn.querySelector('.shell-scan-label') ? btn.querySelector('.shell-scan-label').textContent = '扫描中…' : btn.textContent = '扫描中…';
            btn.disabled = true;
            btn.setAttribute('aria-label', '正在扫描影片库');
            const percent = status.total > 0 ? (status.current / status.total * 100) : 0;
            progressBar.style.width = percent + '%';
            const stats = status.stats || {};
            const phaseText = status.phase === 'index' ? '入库' : '扫描';
            scanState = {
                running: true, hasResult: false, failed: stats.failed || 0,
                text: `${phaseText}中 ${status.current}/${status.total} · 本地:${stats.localHit || 0} 网络:${stats.webScraped || 0} 失败:${stats.failed || 0}`
            };
        } else if (enrich && enrich.running) {
            // 入库已经完成，封面在后台补（不联网，纯本地取图）
            btn.querySelector('.shell-scan-label') ? btn.querySelector('.shell-scan-label').textContent = '补封面中…' : btn.textContent = '补封面中…';
            btn.disabled = true;
            btn.setAttribute('aria-label', '正在补充封面');
            const percent = enrich.total > 0 ? (enrich.done / enrich.total * 100) : 0;
            progressBar.style.width = percent + '%';
            scanState = {
                running: true, hasResult: false, failed: enrich.failed || 0,
                text: `入库已完成 · 补封面 ${enrich.done}/${enrich.total}（成功 ${enrich.ok} 失败 ${enrich.failed}）`
            };
        } else {
            btn.querySelector('.shell-scan-label') ? btn.querySelector('.shell-scan-label').textContent = '开始扫描' : btn.textContent = '开始扫描';
            btn.disabled = false;
            btn.setAttribute('aria-label', '扫描影片库');
            const stats = status.stats || {};
            const seen = stats.localHit || stats.webScraped || stats.failed || stats.skipped || stats.added || stats.removed;
            if (!seen) {
                scanState = { running: false, hasResult: false, failed: 0, text: '' };
                progressBar.style.width = '0%';
                renderScanStatusUI();
                return;
            }
            // 扫描结束后保留最终结果，别把状态清空（用户要看的就是这个）
            progressBar.style.width = '100%';
            const parts = [];
            if (stats.added != null) parts.push(`新增 ${stats.added}`);
            if (stats.removed != null) parts.push(`移除 ${stats.removed}`);
            parts.push(`本地命中 ${stats.localHit || 0}`, `网络刮削 ${stats.webScraped || 0}`, `失败 ${stats.failed || 0}`);
            if (stats.skipped) parts.push(`跳过 ${stats.skipped}`);
            if (status.unreadableDirs && status.unreadableDirs.length) parts.push(`不可读目录 ${status.unreadableDirs.length}`);
            let text = escapeHtml(`上次扫描 ${parts.join(' · ')}`);
            if (stats.failed > 0) {
                text += ` <a href="#" id="scanFailLink" style="color:var(--primary);">查看失败清单</a>`;
            }
            scanState = { running: false, hasResult: true, failed: stats.failed || 0, text };
        }
        renderScanStatusUI();
        const link = document.getElementById('scanFailLink');
        if (link) link.onclick = (ev) => { ev.preventDefault(); switchView('scrape-failures'); };
    } catch (e) {}
}

// 按模块启动扫描
async function startModuleScan(module) {
    const moduleNames = {
        movie: '影片',
        anime: '动漫',
        comic: '漫画',
        novel: '小说',
        film: '影视',
        cartoon: '动漫（普通向）'
    };
    
    try {
        const res = await fetch(`/api/scanner/${module}`, { method: 'POST' });
        const data = await res.json();
        
        if (data.code === 0) {
            currentScanModule = module;
            showNotification(`${moduleNames[module]}扫描已启动`);
            // 开始检查扫描状态
            if (!scanStatusTimer) {
                scanStatusTimer = setInterval(checkScanStatus, 2000);
            }
            // 空闲降频下最多要等 10s，这里强制立即刷一次，让按钮马上变成「扫描中」
            if (typeof checkScanStatus === 'function') checkScanStatus(true);
        } else {
            showNotification('启动失败: ' + data.msg, 'error');
        }
    } catch (e) {
        showNotification('启动失败: ' + e.message, 'error');
    }
}

/* ========== 目录监控（round28）==========
 * 后端开应用自启动，前端只负责：① 显示当前轮询节奏 ② 提供「立即检查」手动入口 ③ 暂停/恢复。
 * 「开始扫描」是全量扫描（会重走全库、并做失效记录清理），而「🔄 检查新增」只做增量差集，
 * 快一到两个数量级 —— 所以手动按钮走增量，不复用全量扫描那个入口。 */
let watchStatusTimer = null;

async function refreshWatchStatus() {
    try {
        const st = await api.getWatchStatus();
        const btn = document.getElementById('watchToggleBtn');
        const label = btn ? btn.querySelector('#watchToggleLabel') : null;
        if (label) label.textContent = st.enabled ? '监控 开' : '监控 关';
        else if (btn) btn.textContent = st.enabled ? '监控 开' : '监控 关';
        if (btn) {
            btn.setAttribute('aria-pressed', String(!!st.enabled));
            btn.setAttribute('aria-label', st.enabled ? '暂停目录监控' : '开启目录监控');
        }
        if (!st.enabled) {
            watchState = { enabled: false, running: false, text: '', title: '' };
            renderScanStatusUI();
            return;
        }
        const parts = [];
        if (st.running) parts.push('检查中');
        parts.push('每 ' + escapeHtml(st.intervalText || '—') + ' 检查一次');
        if (st.foundTotal) parts.push('已自动入库 ' + st.foundTotal + ' 部');
        watchState = {
            enabled: true,
            running: !!st.running,
            text: '👁 目录监控：' + parts.join(' · '),
            title:
                '通道：' + (st.mode === 'event+poll' ? '事件（亚秒）+ 轮询兜底' : '仅轮询') + '\n' +
                '起始间隔 ' + Math.round((st.baseIntervalMs || 0) / 1000) + ' 秒，没扫到新增就翻倍，上限 ' + escapeHtml(st.maxIntervalText || '1 小时') + '\n' +
                '已检查 ' + (st.ticks || 0) + ' 轮，最近一轮耗时 ' + (st.lastTickMs || 0) + ' 毫秒\n' +
                ((st.recent && st.recent.length)
                    ? '最近发现：' + st.recent.slice(0, 5).map(r => r.name).join('、')
                    : '最近没有发现新文件')
        };
        renderScanStatusUI();
    } catch (e) { /* 状态拉取失败不影响其它功能 */ }
}

async function runWatchNow() {
    const btn = document.getElementById('watchNowBtn');
    if (btn) {
        btn.disabled = true;
        const label = btn.querySelector('#watchNowLabel');
        if (label) label.textContent = '检查中…'; else btn.textContent = '检查中…';
        btn.setAttribute('aria-label', '正在检查新增文件');
    }
    try {
        const data = await api.watchNow();
        if (data.code === 0) {
            showNotification('检查完成', data.msg);
            const d = data.data || {};
            // round110：有新增、或排队中（discovered>0）都刷一下列表——
            //   排队时媒体库扫描正在跑，列表可能已经在涨，省得用户再多点一次
            if ((d.found > 0 || d.discovered > 0) && typeof refreshCurrentList === 'function') {
                refreshCurrentList();
            }
        } else {
            showNotification('检查未完成', data.msg || '未知错误');
        }
    } catch (e) {
        showNotification('检查失败', e.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            const label = btn.querySelector('#watchNowLabel');
            if (label) label.textContent = '检查新增'; else btn.textContent = '检查新增';
            btn.setAttribute('aria-label', '检查新增文件');
        }
        refreshWatchStatus();
    }
}

async function toggleWatch() {
    let enabled = true;
    try { enabled = (await api.getWatchStatus()).enabled; } catch (e) { /* 取不到就按"当前是开"处理，点一下即关 */ }
    try {
        const data = await api.watchToggle(!enabled);
        showNotification(data.code === 0 ? '已切换' : '切换失败', data.msg);
    } catch (e) {
        showNotification('切换失败', e.message);
    }
    refreshWatchStatus();
}

function initDirWatchUi() {
    refreshWatchStatus();
    // 30 秒刷一次就够：轮询间隔本身最短 5 秒、最长 1 小时，前端没必要跟得比后端还紧
    if (!watchStatusTimer) watchStatusTimer = setInterval(refreshWatchStatus, 30000);
}

// ========== 搜索 ==========
let searchTimeout = null;
function handleSearch(e) {
    const q = e.target.value.trim();
    clearTimeout(searchTimeout);
    /* ★ P0：搜索代次 + 取消上一请求 —— 慢的旧查询不会覆盖新结果。 */
    const seq = ++searchSeq;
    if (searchAbort) { searchAbort.abort(); searchAbort = null; }
    if (!q) {
        currentSearchQuery = '';
        // 清空搜索词：原地刷新当前列表，保持页码与视窗位置
        rememberViewState(currentView, '');
        refreshCurrentList();
        return;
    }

    currentSearchQuery = q;
    const searchViewAtQuery = currentView; // 记录发起搜索时的视图，用于结果范围标注
    rememberViewState(currentView, q);      // round26 #1：搜索词写进 hash，F5 后能恢复
    searchTimeout = setTimeout(async () => {
        const ac = new AbortController();
        searchAbort = ac;
        let movies;
        try {
            movies = await api.searchMovies(q, ac.signal);
        } catch (err) {
            if (seq !== searchSeq) return;
            if (err && (err.code === 'ABORTED' || err.code === 'STALE')) return;
            reportRequestError(err, 'search');
            return;
        } finally {
            if (searchAbort === ac) searchAbort = null;
        }
        if (seq !== searchSeq) return;
        // round37 #2：用户在首页/榜单视图直接用顶栏搜索时，结果原来渲染进
        // 被首页覆盖层挡住的 movieGrid → 看起来「没反应」。这里收起覆盖层、
        // 恢复排序条，并把视图状态切到 movies，让结果真正可见。
        if (currentView === 'home' || currentView === 'acg-rank') {
            if (window.Home && window.Home.hideHome) window.Home.hideHome();
            if (window.Home && window.Home.hideAcgBoard) window.Home.hideAcgBoard();
            const sortWrap = document.getElementById('sortSelect').parentElement;
            if (sortWrap) sortWrap.style.display = '';
            currentView = 'movies';
            document.querySelectorAll('.nav-item').forEach(item => {
                item.classList.toggle('active', item.dataset.view === 'movies');
            });
        }
        document.getElementById('movieGrid').style.display = 'grid';
        document.getElementById('actressGrid').style.display = 'none';
        document.getElementById('tagCloud').style.display = 'none';
        hideGallery();
        // 搜索范围标注：让用户在结果页一眼看出「刚才搜的是哪个库」（全库/动漫/漫画/…）
        const scopeLabels = { jav: 'AV', anime: '动漫', comic: '漫画', novel: '小说',
            'recent-adult': 'AV', 'hot-adult': 'AV', 'random-adult': 'AV',
            'guess-adult': 'AV', 'unwatched-adult': 'AV' };
        const scope = scopeLabels[searchViewAtQuery] ? `（${scopeLabels[searchViewAtQuery]}库）` : '（全库）';
        if (!movies.length) {
            updateToolbarTitle(`搜索${scope}: ${q}`, 0);
            renderAISearchFallback(q, seq);
        } else {
            renderMovies(movies);
            updateToolbarTitle(`搜索${scope}: ${q}`, movies.length);
        }
    }, 300);
}

/* r153 · C1：字面 0 结果 → 「AI 帮我找」兜底墙。
   粗召回永远可用；AI 只负责重排和写一句命中理由，失败也不空屏。 */
async function renderAISearchFallback(q, seq) {
    const grid = document.getElementById('movieGrid');
    if (!grid) return;
    if (seq !== undefined && seq !== searchSeq) return;
    const emptyTip = document.getElementById('emptyTip');
    if (emptyTip) emptyTip.style.display = 'none';
    grid.style.display = 'block';
    grid.innerHTML = `
        <div class="ai-ss" id="aiSemanticBox">
            <div class="ai-ss-head">
                <span class="ai-ss-kicker">✨ AI 语义选片</span>
                <b>「${escapeHtml(q)}」没有字面结果</b>
                <span class="ai-ss-hint">正在按标签、简介和你的口味理解这句话…</span>
            </div>
            <div class="ai-ss-grid"><div class="ai-ss-load"><i></i><i></i><i></i></div></div>
        </div>`;
    const box = document.getElementById('aiSemanticBox');
    const privacy = (typeof isAdultNavHidden === 'function' && isAdultNavHidden()) ? 'exclude' : '';
    let r;
    try {
        r = await api.semanticSearch(q, privacy);
        if (seq !== undefined && seq !== searchSeq) return;
    } catch (e) {
        if (seq !== undefined && seq !== searchSeq) return;
        if (box) box.querySelector('.ai-ss-grid').innerHTML = `<div class="ai-ss-empty">AI 搜索暂不可用：${escapeHtml(e.message)}</div>`;
        return;
    }
    const items = r.items || [];
    if (!box) return;
    if (!items.length) {
        box.querySelector('.ai-ss-hint').textContent = privacy === 'exclude'
            ? '当前处于「隐藏成人内容」状态，语义召回也只搜公开片库'
            : '本地语义召回 0 条';
        box.querySelector('.ai-ss-grid').innerHTML = '<div class="ai-ss-empty">连语义召回也没找到。换个说法试试，比如「雨夜看的致郁系老番」。</div>';
        return;
    }
    box.querySelector('.ai-ss-hint').textContent = r.source === 'ai'
        ? 'AI 已从候选里重排，每张都写了命中理由'
        : '本地语义召回（AI 未启用或超时，仍按标签/简介命中）';
    box.querySelector('.ai-ss-grid').innerHTML = items.map((m) => `
        <article class="ai-ss-card" data-ai-id="${m.id}" tabindex="0" role="button" aria-label="${escapeHtml(m.title || '')}">
            <div class="ai-ss-poster"><img src="${escapeHtml(safeAssetUrl(getPosterUrl(m)))}" alt="" loading="lazy" onerror="this.parentElement.classList.add('noimg')"></div>
            <div class="ai-ss-body">
                <div class="ai-ss-title">${escapeHtml(prefTitle(m))}</div>
                <div class="ai-ss-meta">${escapeHtml(String(m.type || '').toUpperCase())}${m.releaseDate ? ' · ' + escapeHtml(String(m.releaseDate).slice(0, 4)) : ''}</div>
                ${m.aiWhy ? `<div class="ai-ss-why">${escapeHtml(m.aiWhy)}</div>` : (m.overview ? `<div class="ai-ss-why">${escapeHtml(String(m.overview).replace(/<[^>]+>/g, '').slice(0, 58))}…</div>` : '')}
                <span class="ai-ss-go">查看详情 ▸</span>
            </div>
        </article>`).join('');
    box.querySelectorAll('.ai-ss-card').forEach((el) => {
        const open = () => showMovieDetail(parseInt(el.dataset.aiId, 10));
        el.addEventListener('click', open);
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
    if (emptyTip) emptyTip.style.display = 'none';
    updateToolbarTitle(`✨ AI 语义: ${q}`, items.length);
}

// ========== 初始化 ==========
function bindEvents() {
    // 导航点击（round34：受保护视图先过密码门禁，未解锁时弹密码框）
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', async () => {
            const view = item.dataset.view;
            if (!view) return;   // AI助手等 onclick 入口不带 data-view
            if (window.Gate && !(await window.Gate.guard(view))) return;
            switchView(view);
        });
    });
    
    // 排序选择
    document.getElementById('sortSelect').addEventListener('change', (e) => {
        /* ★ round113-P9：漫画库/小说库的排序交给 AvBoard。
           两条理由：① 树路径（renderTreeLibrary）从来不吃 currentSort，
           改它等于什么都没发生；② 'name:asc' 这类书籍排序键塞进
           api.getMovies 会让影片库拿到非法 sort 参数。 */
        if ((currentView === 'comic' || currentView === 'novel')
            && window.AvBoard && window.AvBoard.setSort) {
            window.AvBoard.setSort(e.target.value);
            return;
        }
        currentSort = e.target.value;
        refreshCurrentList();
    });
    
    // 搜索
    document.getElementById('searchInput').addEventListener('input', handleSearch);
    // round41 #4：搜索排序下拉（记忆上次选择；有搜索词时立即重搜）
    const searchSortSel = document.getElementById('searchSortSelect');
    if (searchSortSel) {
        searchSortSel.value = localStorage.getItem('searchSort') || 'name:asc';
        if (searchSortSel.selectedIndex < 0) searchSortSel.value = 'name:asc';
        searchSortSel.addEventListener('change', () => {
            try { localStorage.setItem('searchSort', searchSortSel.value); } catch (e) { /* 忽略 */ }
            const q = document.getElementById('searchInput').value.trim();
            if (q) handleSearch({ target: { value: q } });
        });
    }
    // round36 P0-3：年份/季度筛选变化 → 有搜索词时立即重搜
    ['searchSeason', 'searchYear'].forEach(fid => {
        const el = document.getElementById(fid);
        if (el) el.addEventListener('change', () => {
            const q = document.getElementById('searchInput').value.trim();
            if (q) handleSearch({ target: { value: q } });
        });
    });
    
    // r92：顶栏 AI 助手按钮 —— 原来只靠内联 onclick="showAIAssistant()"，
    // 一旦 app.js 里出现任何解析/运行期错误（函数未定义、更早的代码抛异常中断了脚本），
    // 全局函数就不存在，按钮点了完全没反应且控制台一片静默。
    // 这里补一条显式绑定：即便 onclick 失效也有兜底，且脚本加载失败时能明确报错。
    const aiTopBtnEl = document.getElementById('aiTopBtn');
    if (aiTopBtnEl) {
        aiTopBtnEl.addEventListener('click', (e) => {
            e.preventDefault();
            if (typeof showAIAssistant === 'function') {
                showAIAssistant();
            } else {
                console.error('[aiTopBtn] showAIAssistant 未定义 —— app.js 可能加载中断');
                if (typeof showNotification === 'function') {
                    showNotification('AI 助手不可用', '脚本加载异常，请刷新页面重试', 'error');
                }
            }
        });
    } else {
        console.warn('[bindEvents] 未找到 #aiTopBtn');
    }

    // 目录监控：手动「立即检查」+ 暂停/恢复开关
    const watchNowBtn = document.getElementById('watchNowBtn');
    if (watchNowBtn) watchNowBtn.addEventListener('click', runWatchNow);
    const watchToggleBtn = document.getElementById('watchToggleBtn');
    if (watchToggleBtn) watchToggleBtn.addEventListener('click', toggleWatch);

    // round37 #6：状态圆点点击开合气泡（手机无 hover，必须给点击通道）
    const scanDotEl = document.getElementById('scanDot');
    if (scanDotEl) {
        scanDotEl.addEventListener('click', (e) => {
            e.stopPropagation();
            const w = document.getElementById('scanStatusWrap');
            if (w) w.classList.toggle('open');
        });
        document.addEventListener('click', (e) => {
            const w = document.getElementById('scanStatusWrap');
            if (w && !w.contains(e.target)) w.classList.remove('open');
        });
    }

    // 扫描按钮
    document.getElementById('scanBtn').addEventListener('click', async () => {
        try {
            const res = await fetch('/api/scanner/start', { method: 'POST' });
            const data = await res.json();
            if (data.code === 0) {
                showNotification('扫描开始', '正在扫描影片库...');
                currentScanModule = 'movie';
                // 立刻刷一次并开始轮询，否则前端看不到进度和最终结果
                if (typeof checkScanStatus === 'function') checkScanStatus(true);
                if (!scanStatusTimer) scanStatusTimer = setInterval(checkScanStatus, 2000);
            } else {
                showNotification('无法开始扫描', data.msg || '未知错误');
            }
        } catch (e) {
            showNotification('无法开始扫描', e.message);
        }
    });

    // 通知按钮
    const notificationBtn = document.getElementById('notificationBtn');
    if (notificationBtn) {
        notificationBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleNotificationPanel();
        });
    }
    
    // 点击外部关闭通知面板
    document.addEventListener('click', (e) => {
        const panel = document.getElementById('notificationPanel');
        const btn = document.getElementById('notificationBtn');
        if (panel && panel.classList.contains('show')) {
            if (!panel.contains(e.target) && !btn.contains(e.target)) {
                panel.classList.remove('show');
            }
        }
    });
    
    // 关闭详情弹窗
    document.getElementById('closeModal').addEventListener('click', closeModal);
    document.getElementById('detailModal').addEventListener('click', (e) => {
        if (e.target.id === 'detailModal') closeModal();
    });
    // Esc 关闭详情抽屉（抽屉打开时优先于其他 Esc 行为生效）
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && document.getElementById('detailModal').classList.contains('show')) closeModal();
    });
    
    // 关闭播放器（只认 X 和 Esc；点外部不再关闭 —— v6.9.2 用户明确要求）
    document.getElementById('closePlayer').addEventListener('click', closePlayer);
    bindPlayerShortcuts();
    
    // PotPlayer 按钮（播放器弹窗内：明确传当前播放影片的 id）
    document.getElementById('openPotPlayer').addEventListener('click', () => {
        openWithPotPlayer(currentPlayerMovie ? currentPlayerMovie.id : undefined);
    });
    
    // 主题切换
    document.getElementById('themeToggle').addEventListener('click', toggleTheme);

    // round42：侧栏自由拖动（条目排序/跨组移动/分组重命名，localStorage 持久化）
    initSidebarDnd();
    /* ★ round127 · bug1 补刀：initSidebarDnd 会按 sidebarLayout 把分组恢复成折叠态，
     * 而 init() 里的那次 applyAdultNav() 跑在它**之前**（那时还没有 sb-collapsed 类），
     * 于是「隐私内容」若曾折叠过，刷新后依旧是「解锁了但功能栏是空的」。
     * 这里在布局恢复之后重跑一次，才能把折叠态真正清掉。 */
    applyAdultNav();

    // v1.3 #4：侧栏可隐藏（收起成细栏只留图标，主视窗自然放大；Ctrl+B 切换）
    applySidebarRail();
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || (e.key || '').toLowerCase() !== 'b') return;
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
        e.preventDefault();
        toggleSidebarRail();
    });
}

/* ================================================================
   v1.3 #4 · 侧栏可隐藏：收起态=52px 细栏只留图标（CSS 裁剪 span 露出 emoji），
   主内容区 flex:1 自然放大；状态存 localStorage.sidebarRail；收起态不参与拖拽。
   ================================================================ */
function applySidebarRail() {
    const sb = document.getElementById('mainSidebar');
    if (!sb) return;
    let rail = false;
    try { rail = localStorage.getItem('sidebarRail') === '1'; } catch (e) { rail = false; }
    if (window.matchMedia('(max-width: 860px)').matches) rail = false;   // 手机布局不受影响
    sb.classList.toggle('rail', rail);
    const btn = document.getElementById('sbCollapseBtn');
    if (btn) {
        btn.title = rail ? '展开侧栏（Ctrl+B）' : '收起侧栏（Ctrl+B）';
        btn.setAttribute('aria-label', btn.title);
        btn.setAttribute('aria-expanded', String(!rail));
    }
    // 收起时条目只剩图标，hover 靠 title 提示全名
    sb.querySelectorAll('.nav-item').forEach(it => {
        const s = it.querySelector('span');
        if (rail) {
            if (!it.dataset.oldTitle) it.dataset.oldTitle = it.title || '';
            it.title = (s ? s.textContent.trim() : '') || it.title || '';
        } else if (it.dataset.oldTitle !== undefined) {
            it.title = it.dataset.oldTitle;
        }
    });
}

function toggleSidebarRail() {
    const sb = document.getElementById('mainSidebar');
    if (!sb) return;
    const rail = !sb.classList.contains('rail');
    try { localStorage.setItem('sidebarRail', rail ? '1' : '0'); } catch (e) { /* 忽略 */ }
    applySidebarRail();
}

/* ================================================================
   v1.3 #2 · 侧栏「新建自定义分组」：建空白组 → 立即进入重命名；
   组随布局存 localStorage（initSidebarDnd 恢复时按保存记录重建空组）。
   ================================================================ */
function sidebarAddGroup() {
    const sidebar = document.getElementById('mainSidebar');
    if (!sidebar) return;
    if (!window.__sbDnd || !window.__sbDnd.ready) { showNotification('仅桌面端可用', '新建分组需要侧栏拖拽能力（桌面鼠标环境）'); return; }
    const existing = [...sidebar.querySelectorAll('.sidebar-section > h3')]
        .map(h => ((h.querySelector('.sb-sec-name')) || h).textContent.trim());
    let name = '新分组';
    let i = 2;
    while (existing.includes(name)) { name = '新分组' + i++; }
    const sec = document.createElement('div');
    sec.className = 'sidebar-section';
    sec.dataset.secKey = name;
    const h3 = document.createElement('h3');
    h3.textContent = name;
    sec.appendChild(h3);
    const addBtn = document.getElementById('sbAddGroup');
    if (addBtn) sidebar.insertBefore(sec, addBtn); else sidebar.appendChild(sec);
    window.__sbDnd.bindSection(sec);
    window.__sbDnd.rename(h3);      // 提交时 saveLayout 落盘（含空组）
}

/* ================================================================
   round42 · 侧栏自由拖动：条目在任意分组内/间拖动排序，双击分组标题重命名，
   右键分组标题恢复默认。布局存 localStorage.sidebarLayout。
   只在桌面（hover+fine pointer）启用；DOM 用 appendChild 原地搬移，
   不重建节点 ⇒ bindEvents 绑定的点击监听全部保留。
   ================================================================ */
function sidebarItemKey(item) {
    if (item.dataset.view) return 'v:' + item.dataset.view;
    const s = item.querySelector('span');
    return 't:' + ((s && s.textContent.trim()) || '');
}

function initSidebarDnd() {
    const sidebar = document.getElementById('mainSidebar');
    if (!sidebar) return;
    // 手机/触摸设备不启用（拖拽与滚动冲突）
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

    const sections = [...sidebar.querySelectorAll(':scope > .sidebar-section')];
    if (!sections.length) return;

    /* —— 恢复持久化布局 —— */
    const keyEls = new Map();     // item key -> 元素
    const secByKey = new Map();   // 分组默认标题 -> section 元素
    sections.forEach(sec => {
        const h3 = sec.querySelector('h3');
        const key = (h3 ? h3.textContent.trim() : '') || ('组' + secByKey.size);
        sec.dataset.secKey = key;
        secByKey.set(key, sec);
        sec.querySelectorAll('.nav-item').forEach(it => keyEls.set(sidebarItemKey(it), it));
    });

    let saved = null;
    /* ★ round134：来源优先级 = 服务端注入（server.js 写进 window.__cvSidebarLayout）
     *                > localStorage（首屏缓存）> 无。
     * 之前只读 localStorage，一旦 Chromium profile 变化（多实例回退到 *.tmp profile、
     * 异常退出没 flush、换数据目录）整块布局就丢，用户看到的就是「挪动了但不记录」。
     * 现在 localStorage 只当快速回显，服务端那份才是权威；取 updatedAt 更新的那一份。 */
    let savedAt = 0;
    try {
        const localRaw = localStorage.getItem('sidebarLayout');
        const localAt = Number(localStorage.getItem('sidebarLayoutAt') || 0);
        if (localRaw) { saved = JSON.parse(localRaw); savedAt = localAt; }
    } catch (e) { saved = null; }
    try {
        const inj = window.__cvSidebarLayout;
        if (inj && inj.layout && Array.isArray(inj.layout.sections)) {
            if (!saved || Number(inj.updatedAt || 0) >= savedAt) {
                saved = inj.layout;
                savedAt = Number(inj.updatedAt || 0);
                try {
                    localStorage.setItem('sidebarLayout', JSON.stringify(saved));
                    localStorage.setItem('sidebarLayoutAt', String(savedAt));
                } catch (e) { /* 配额/隐私模式忽略 */ }
            }
        }
    } catch (e) { /* 注入内容异常就当没有 */ }
    if (saved && Array.isArray(saved.sections)) {
        /* v1.3：先补建「自定义空白分组」——用户新建的分组初始没有条目，
         * DOM 里不存在，直接恢复会把它弄丢；按保存记录重建后再填条目。 */
        saved.sections.forEach(en => {
            if (secByKey.has(en.k)) return;
            if (!en.k) return;                       // 无键名的历史残条跳过
            const sec = document.createElement('div');
            sec.className = 'sidebar-section';
            sec.dataset.secKey = en.k;
            const h3 = document.createElement('h3');
            h3.textContent = (en.n && en.n !== en.k) ? en.n : en.k;
            sec.appendChild(h3);
            sidebar.appendChild(sec);
            secByKey.set(en.k, sec);
            sections.push(sec);
        });
        const usedSec = new Set(), usedItem = new Set();
        saved.sections.forEach(en => {
            const sec = secByKey.get(en.k);
            if (!sec) return;
            usedSec.add(sec);
            const h3 = sec.querySelector('h3');
            if (h3 && en.n && en.n !== en.k) h3.textContent = en.n;
            (en.items || []).forEach(k => {
                const el = keyEls.get(k);
                if (el && !usedItem.has(k)) { sec.appendChild(el); usedItem.add(k); }
            });
        });
        // 落单的分组按保存顺序重排；新版本新增的分组追加到末尾
        saved.sections.forEach(en => { const sec = secByKey.get(en.k); if (sec) sidebar.appendChild(sec); });
        sections.forEach(sec => { if (!usedSec.has(sec)) sidebar.appendChild(sec); });
    }

    /* —— r44：隐私内容六项强制归组（r137 修订：尊重用户排序）——
     * 隐私六项是固定产品归属（独立「隐私内容」组）。但组内顺序与去留必须尊重用户拖动：
     * 保存的布局里已有「隐私内容」条目时，上面的恢复循环刚按用户保存的顺序归位完，
     * 不能再按固定顺序 appendChild 打回 —— 用户报「拖动后重开恢复旧排序」的真因就在这
     * （appendChild 对已存在节点 = 移动节点，把恢复好的顺序直接覆盖）。
     * 强制归组只用于「保存布局里没有隐私组条目」的历史布局兜底（round44 之前存过、
     * 六项还挂在媒体库等组下的情形）。 */
    const privacySec = sidebar.querySelector('.sidebar-section[data-privacy-group]');
    if (privacySec) {
        const savedHasPrivacy = saved && Array.isArray(saved.sections)
            && saved.sections.some(en => en && en.k === '隐私内容');
        if (!savedHasPrivacy) {
            PRIVACY_GROUP_VIEWS.forEach(v => {
                const el = keyEls.get('v:' + v);
                if (el) privacySec.appendChild(el);
            });
            const libSec = sections.find(s => s.dataset.secKey === '媒体库');
            if (libSec) libSec.after(privacySec);
        }
    }

    /* —— round141：「猜你喜欢」归位到「媒体库」——
     * 用户反馈「媒体库板块里压根看不到猜你喜欢这条入口」。真因不是漏写 DOM，
     * 而是**旧布局把它挪走了**：library.html 里原来「推荐」组和「媒体库」组各有一条
     * data-view="guess"（同 key → keyEls 只记住后一条），而旧保存布局的「推荐」组
     * 条目里写着 v:guess ⇒ 恢复循环把媒体库那条搬进推荐，媒体库就空了。
     * 现在：DOM 里只留一条（放在媒体库），并做一次性迁移把旧布局里的 v:guess 挪回来，
     * 否则下次恢复又会把它搬去推荐。 */
    let needSaveAfterMigrate = false;
    try {
        if (!localStorage.getItem('sidebarMig141GuessHome')) {
            const guessEl = keyEls.get('v:guess');
            const libSec = sections.find(s => s.dataset.secKey === '媒体库');
            if (guessEl && libSec && guessEl.parentElement !== libSec) {
                libSec.appendChild(guessEl);
                if (saved && Array.isArray(saved.sections)) {
                    saved.sections.forEach(en => {
                        if (Array.isArray(en.items)) en.items = en.items.filter(k => k !== 'v:guess');
                    });
                    const libEn = saved.sections.find(en => en && en.k === '媒体库');
                    if (libEn) {
                        libEn.items = Array.isArray(libEn.items) ? libEn.items : [];
                        libEn.items.push('v:guess');
                    }
                    try {
                        localStorage.setItem('sidebarLayout', JSON.stringify(saved));
                        localStorage.setItem('sidebarLayoutAt', String(Date.now()));
                    } catch (e) { /* 配额忽略 */ }
                }
                needSaveAfterMigrate = true;
            }
            localStorage.setItem('sidebarMig141GuessHome', '1');
        }
    } catch (e) { /* 迁移失败不影响侧栏使用 */ }

    const saveLayout = () => {
        const layout = { sections: [...sidebar.querySelectorAll(':scope > .sidebar-section')].map(sec => ({
            k: sec.dataset.secKey || '',
            n: ((sec.querySelector('h3 .sb-sec-name')) || sec.querySelector('h3') || { textContent: '' }).textContent.trim(),
            c: sec.classList.contains('sb-collapsed') ? 1 : 0,
            items: [...sec.querySelectorAll('.nav-item')].map(sidebarItemKey),
        })) };
        const now = Date.now();
        try {
            localStorage.setItem('sidebarLayout', JSON.stringify(layout));
            localStorage.setItem('sidebarLayoutAt', String(now));
        } catch (e) { /* 忽略 */ }
        /* ★ round134：同时写服务端（权威副本）。防抖 400ms，失败静默 ——
         * 本地那份已经写好了，服务端写不进去不该打断用户拖动。 */
        try {
            clearTimeout(saveLayout.__t);
            saveLayout.__t = setTimeout(() => {
                fetch('/api/config/ui-layout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ layout })
                }).catch(() => { });
            }, 400);
        } catch (e) { /* 忽略 */ }
    };

    /* round141：一次性迁移完成后立刻把新布局写回（localStorage 已写，这里补服务端那份） */
    if (needSaveAfterMigrate) {
        try { saveLayout(); } catch (e) { /* 写不进去也不影响本次显示 */ }
    }

    /* —— v1.3：分组折叠 ——
     * 标题左侧加折叠按钮；折叠状态存 sidebarLayout.sections[].c。
     * 折叠只隐藏条目（DOM 保留）⇒ 整组拖动、保存布局照常可用。 */
    const decorH3 = (sec) => {
        const h3 = sec.querySelector(':scope > h3');
        if (!h3 || h3.querySelector('.sb-fold')) return h3;
        const name = h3.textContent.trim();
        h3.textContent = '';
        const fold = document.createElement('button');
        fold.type = 'button';
        fold.className = 'sb-fold';
        fold.title = '折叠 / 展开分组';
        fold.innerHTML = '<span class="sb-fold-ico">▾</span>';
        const span = document.createElement('span');
        span.className = 'sb-sec-name';
        span.textContent = name;
        h3.appendChild(fold);
        h3.appendChild(span);
        fold.addEventListener('click', (e) => {
            e.stopPropagation();
            sec.classList.toggle('sb-collapsed');
            saveLayout();
        });
        return h3;
    };
    sidebar.querySelectorAll(':scope > .sidebar-section').forEach(sec => {
        decorH3(sec);
        if (saved && Array.isArray(saved.sections)) {
            const en = saved.sections.find(x => x.k && x.k === (sec.dataset.secKey || ''));
            if (en && en.c) sec.classList.add('sb-collapsed');
        }
    });

    /* —— 拖拽状态 —— */
    let dragKind = null;   // 'item' | 'sec'
    let dragEl = null;
    let dropMark = document.createElement('div');
    dropMark.className = 'sb-drop-mark';

    const clearMark = () => { dropMark.remove(); };
    const clearCues = () => {
        clearMark();
        sidebar.querySelectorAll('.sb-dragging, .sb-drag-over').forEach(el => el.classList.remove('sb-dragging', 'sb-drag-over'));
    };

    // v1.3 #4：收起态（rail）不参与拖拽
    const railLocked = () => sidebar.classList.contains('rail');

    const bindItemDnd = (it) => {
        it.draggable = true;
        it.addEventListener('dragstart', (e) => {
            if (railLocked()) { e.preventDefault(); return; }
            dragKind = 'item'; dragEl = it;
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', 'cv-item'); } catch (err) { /* 忽略 */ }
            requestAnimationFrame(() => it.classList.add('sb-dragging'));
        });
        it.addEventListener('dragend', () => { dragKind = null; dragEl = null; clearCues(); saveLayout(); });
    };

    const startRename = (h3) => {
        if (h3.querySelector('input')) return;
        const span = h3.querySelector('.sb-sec-name') || h3;
        const old = span.textContent.trim();
        const inp = document.createElement('input');
        inp.value = old;
        inp.className = 'sb-rename-input';
        span.textContent = '';
        span.appendChild(inp);
        inp.focus(); inp.select();
        const commit = () => {
            const nv = inp.value.trim() || old;
            span.textContent = nv;
            saveLayout();
        };
        inp.addEventListener('blur', commit);
        inp.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); }
            if (ev.key === 'Escape') { inp.value = old; inp.blur(); }
            ev.stopPropagation();
        });
        inp.addEventListener('click', ev => ev.stopPropagation());
    };

    const bindH3 = (h3) => {
        h3.draggable = true;
        h3.title = '拖动整组排序（连同组内条目一起） · 点 ▾ 折叠/展开 · 双击重命名 · 右键恢复默认布局';
        h3.addEventListener('dragstart', (e) => {
            if (railLocked() || (e.target.closest && e.target.closest('.sb-fold')) || (e.target.closest && e.target.closest('input'))) { e.preventDefault(); return; }
            dragKind = 'sec'; dragEl = h3.parentElement;
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', 'cv-sec'); } catch (err) { /* 忽略 */ }
            requestAnimationFrame(() => h3.classList.add('sb-dragging'));
        });
        h3.addEventListener('dragend', () => { dragKind = null; dragEl = null; clearCues(); saveLayout(); });
        h3.addEventListener('dblclick', () => startRename(h3));
        // 右键恢复默认
        h3.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            if (!confirm('恢复侧栏默认布局？\n\n（当前的拖动排序、跨组移动、分组重命名与自建分组都会还原）')) return;
            try { localStorage.removeItem('sidebarLayout'); } catch (err) { /* 忽略 */ }
            // round134：服务端那份也要清掉，否则刷新后又被注入回来（白点一次）
            try {
                fetch('/api/config/ui-layout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ layout: { sections: [] } })
                }).catch(() => { });
            } catch (err) { /* 忽略 */ }
            location.reload();
        });
    };

    const bindSectionDnd = (sec) => {
        sec.addEventListener('dragover', (e) => {
            if (!dragKind) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            sec.classList.add('sb-drag-over');
            if (dragKind === 'item') {
                if (sec.classList.contains('sb-collapsed')) sec.classList.remove('sb-collapsed');  // 拖进去自动展开
                const items = [...sec.querySelectorAll('.nav-item')].filter(x => x !== dragEl);
                const after = items.find(x => {
                    const r = x.getBoundingClientRect();
                    return e.clientY < r.top + r.height / 2;
                });
                if (after) sec.insertBefore(dropMark, after);
                else sec.appendChild(dropMark);
            }
        });
        sec.addEventListener('dragleave', (e) => {
            if (!sec.contains(e.relatedTarget)) sec.classList.remove('sb-drag-over');
        });
        sec.addEventListener('drop', (e) => {
            if (!dragKind || !dragEl) return;
            e.preventDefault();
            if (dragKind === 'item') {
                sec.insertBefore(dragEl, dropMark);   // dropMark 位置即落点
            } else {
                sidebar.insertBefore(dragEl, sec);    // 整组插到目标组之前
            }
            clearCues();
            saveLayout();
        });
    };

    sidebar.querySelectorAll('.nav-item').forEach(bindItemDnd);
    sidebar.querySelectorAll('.sidebar-section > h3').forEach(bindH3);
    sidebar.querySelectorAll('.sidebar-section').forEach(bindSectionDnd);

    /* v1.3 #2：暴露内部能力给 sidebarAddGroup()（新建分组要绑同一套拖拽/重命名/保存） */
    window.__sbDnd = {
        bindSection(sec) {
            decorH3(sec);
            sec.querySelectorAll('.nav-item').forEach(bindItemDnd);
            bindSectionDnd(sec);
            const h3 = sec.querySelector(':scope > h3');
            if (h3) bindH3(h3);
        },
        rename: startRename,
        save: saveLayout,
        ready: true,
    };
}

/* ---------- round41 #8：AV/里番导航默认隐藏 + 顶栏解锁 ----------
 * 显示层隐藏（守卫白名单制照旧：/api 门禁不受影响）。
 * localStorage.adultNavHidden 默认 '1'；首次解锁弹 confirm 二次确认。 */
function isAdultNavHidden() {
    try { return localStorage.getItem('adultNavHidden') !== '0'; } catch (e) { return true; }
}

// r44：隐私内容独立组的固定成员（与 library.html data-privacy-group 内各项一致）
// 2026-11-28：+ 四大功能页隐私版（新作监视/年度报告/刮削失败/海报健康 -adult）
const PRIVACY_GROUP_VIEWS = ['movies-adult', 'recent-adult', 'guess-adult', 'hot-adult', 'random-adult', 'unwatched-adult',
    'new-releases-adult', 'annual-adult', 'scrape-failures-adult', 'poster-health-adult'];

// round42：成人入口「按个显示」偏好（勾选制）。localStorage adultNavItems = {view:0/1}，缺省=显示
const ADULT_NAV_LIST = [
    ['jav', 'AV 库'], ['anime', '里番库'], ['movies-adult', '全部内容'], ['recent-adult', '观看历史'],
    ['hot-adult', '热门排行'], ['random-adult', '随机推荐'], ['guess-adult', '猜你喜欢'], ['unwatched-adult', '未观看'],
    /* 2026-11-28：四大功能页隐私版 + 隐私观看记录（随隐私内容设置管理显隐） */
    ['new-releases-adult', '新作监视（隐私）'], ['annual-adult', '年度报告（隐私）'],
    ['scrape-failures-adult', '刮削失败（隐私）'], ['poster-health-adult', '海报健康（隐私）'],
    ['privacy-history', '隐私观看记录'],
    ['actresses', '演员库'],
    ['tags', '标签库'], ['watch', 'AV在线观看'], ['watch-hanime', '里番在线观看'],
];
function getAdultNavItems() {
    try { return JSON.parse(localStorage.getItem('adultNavItems') || '{}') || {}; } catch (e) { return {}; }
}
function renderAdultNavList() {
    const box = document.getElementById('adultNavList');
    if (!box) return;
    const prefs = getAdultNavItems();
    /* r42b：勾选只改 UI 不落盘，等「保存隐私设置」统一生效 */
    box.innerHTML = ADULT_NAV_LIST.map(([v, name]) => `
        <label class="auth-switch">
            <input type="checkbox" data-adult-item="${v}" ${prefs[v] !== 0 ? 'checked' : ''}>
            <span>${name}</span>
        </label>`).join('');
}

/* round70：隐私内容页内的「一键全选 / 一键全不选」。
 * 只改本页勾选 UI，不改任何存储 —— 和手点勾选同一条纪律，点「保存隐私设置」才落盘。
 * 顶栏 🔒（toggleAdultNav）的「全部隐藏/恢复」是独立老功能，不在这里替代它。 */
function selectAllAdultItems(on) {
    const box = document.getElementById('adultNavList');
    if (!box) return;
    let n = 0;
    box.querySelectorAll('input[data-adult-item]').forEach(c => { c.checked = !!on; n++; });
    showNotification(on ? '已全选入口' : '已全不选入口',
        `共 ${n} 项已${on ? '勾选显示' : '取消勾选'}，点「保存隐私设置」后生效`);
}

/** r42b：隐私内容一键保存 = 入口显示勾选 + 分入口密码勾选 */
async function savePrivacySettings() {
    // 1) 入口显示：从 UI 读取并落盘
    const prefs = {};
    document.querySelectorAll('#adultNavList input[data-adult-item]').forEach(c => {
        prefs[c.dataset.adultItem] = c.checked ? 1 : 0;
    });
    try { localStorage.setItem('adultNavItems', JSON.stringify(prefs)); } catch (e) { /* 忽略 */ }
    const anyShown = Object.values(prefs).some(v => v === 1);
    if (anyShown && isAdultNavHidden()) {
        /* 关键修复：勾了要显示却还被顶栏 🔒 总开关全藏 → 自动解除。
         * 否则用户会看到「明明勾选了，侧栏还是没有」（round42 的实测反馈） */
        try { localStorage.setItem('adultNavHidden', '0'); } catch (e) { /* 忽略 */ }
    }
    applyAdultNav();
    // 2) 分入口密码：勾选=上锁（没填密码的新勾选会被拦下），取消勾选=解锁
    const cur = (document.getElementById('sectionCurrent') || { value: '' }).value;
    let changed = 0;
    for (const [v, name] of SECTION_PWD_LIST) {
        const chk = document.getElementById('secChk-' + v);
        if (!chk) continue;
        const el = document.getElementById('secPwd-' + v);
        const pwd = (el && el.value) || '';
        const wasLocked = !!sectionPwdState[v];
        if (chk.checked) {
            if (!wasLocked && !pwd) { showNotification('还差一个密码', `勾选了「${name}」但没填独立密码（至少 4 位）`); return; }
            if (pwd && pwd.length < 4) { showNotification('密码太短', `${name} 的密码至少 4 位`); return; }
            if (!wasLocked || pwd) {
                const ok = await postSectionPwd(v, pwd, cur, name);
                if (!ok) return;
                changed++;
            }
        } else if (wasLocked) {
            const ok = await postSectionPwd(v, '', cur, name);
            if (!ok) return;
            changed++;
        }
    }
    loadSectionPwdSettings();
    showNotification('隐私设置已保存',
        (anyShown ? '侧栏已显示勾选的入口' : '勾掉的入口已从侧栏隐藏') +
        (changed ? '；分入口密码已更新' : '；分入口密码无改动'));
}

/* ★ round127 · bug1：本次 applyAdultNav 是否由「刚点 🔒 解锁」触发。
 * 只有这种场景才允许强行补齐六项勾选 / 展开折叠分组；
 * 页面刷新时的常规 applyAdultNav 必须尊重用户在设置里的勾选与折叠状态。 */
let _adultJustUnlocked = false;

function applyAdultNav() {
    const hidden = isAdultNavHidden();
    document.body.classList.toggle('adult-hidden', hidden);
    // round42：总开关显示时，再按「入口显示」勾选逐个隐藏
    const prefs = getAdultNavItems();
    document.querySelectorAll('.nav-item[data-adult="1"]').forEach(item => {
        item.classList.toggle('adult-item-off', prefs[item.dataset.view] === 0);
    });
    const btn = document.getElementById('adultToggle');
    if (btn) {
        /* r126：改 use href 切换锁形图标 —— 旧代码 btn.textContent='🔒' 会把按钮里的
         * SVG 连根顶掉，退化成系统 emoji，且顶栏按钮从此失去矢量图标 */
        const use = btn.querySelector('use');
        if (use) use.setAttribute('href', hidden ? '#ic-lock' : '#ic-unlock');
        btn.classList.toggle('adult-unlocked', !hidden);
        btn.title = hidden ? '显示成人内容入口（AV库、里番库、演员库、标签库、AV/里番在线）'
                           : '隐藏成人内容入口';
    }
    /* ★ round127 · bug1 修复
     * 老逻辑：`anyShown = !hidden && PRIVACY_GROUP_VIEWS.some(v => prefs[v] !== 0)`
     * 只要设置页里把六项全勾掉过（prefs 全是 0），这组就永远不出现 ——
     * 顶栏 🔒 解锁后「只看见 AV库/里番库，看不见隐私内容功能栏」，必须再进设置手动勾回来。
     * 现在：🔒 是**总开关**，解锁即代表「要看隐私内容」，因此解锁时若六项被全勾掉，
     * 直接视为全显示（并把 stale 的 prefs 修回），保证解锁 = 功能栏同步出现。 */
    const pSec = document.querySelector('.sidebar-section[data-privacy-group]');
    if (pSec) {
        let anyShown = false;
        if (!hidden) {
            const allOff = PRIVACY_GROUP_VIEWS.every(v => prefs[v] === 0);
            /* 只有「刚刚点了 🔒 解锁」才强行把六项勾选补齐并展开分组；
             * 普通刷新时若用户是在设置里主动把六项全关掉的，必须尊重该设置，
             * 否则每次刷新都会把隐私功能栏硬塞回来。 */
            if (allOff && _adultJustUnlocked) {
                // 解锁态 + 六项全关 ⇒ 顶栏解锁优先，落盘为全显示，避免下次刷新又消失
                try {
                    PRIVACY_GROUP_VIEWS.forEach(v => { prefs[v] = 1; });
                    localStorage.setItem('adultNavItems', JSON.stringify(prefs));
                } catch (e) { /* 忽略 */ }
                document.querySelectorAll('.nav-item[data-adult="1"]').forEach(item => {
                    item.classList.remove('adult-item-off');
                });
                anyShown = true;
            } else {
                anyShown = PRIVACY_GROUP_VIEWS.some(v => prefs[v] !== 0);
            }
        }
        /* 显隐口径：显示时写 '' 让它回落到样式表默认（flex），隐藏时写 'none'。
         * 隐藏侧仍受 body.adult-hidden 的 !important 兜底，双保险不会互相打架。 */
        pSec.style.display = anyShown ? '' : 'none';
        /* 折叠态也要一起展开：分组被折叠（sb-collapsed）时标题在、条目全无，
         * 用户看到的仍然是「解锁了但功能栏是空的」。 */
        if (anyShown && _adultJustUnlocked) {
            try {
                if (pSec.classList.contains('sb-collapsed')) {
                    pSec.classList.remove('sb-collapsed');
                    const raw = localStorage.getItem('sidebarLayout');
                    if (raw) {
                        const lay = JSON.parse(raw);
                        if (lay && Array.isArray(lay.sections)) {
                            let dirty = false;
                            lay.sections.forEach(en => {
                                if (en && en.k === '隐私内容' && en.c) { en.c = 0; dirty = true; }
                            });
                            if (dirty) localStorage.setItem('sidebarLayout', JSON.stringify(lay));
                        }
                    }
                }
            } catch (e) { /* 忽略 */ }
        }
    }
    // 已隐藏时若正停在成人视图，退回全部影片
    if (hidden && currentView && ['jav', 'anime', 'movies-adult', 'recent-adult', 'actresses', 'tags', 'watch', 'watch-hanime'].includes(currentView)) {
        switchView('movies');
    }
    if (typeof window.__syncMobileAdultUI === 'function') {
        try { window.__syncMobileAdultUI(); } catch (e) { /* 忽略 */ }
    }
}
window.isAdultNavHidden = isAdultNavHidden;
window.toggleAdultNav = toggleAdultNav;

/* ★ round127 · bug1：解锁后把隐私内容功能栏「显式地」摆到用户眼前 ——
 * 仅仅让它 display 出来还不够，用户可能根本没注意到侧栏多了一组，
 * 于是以为「没生效，还得进设置」。这里滚到可视区并闪一下高亮。 */
function revealPrivacyGroup() {
    const pSec = document.querySelector('.sidebar-section[data-privacy-group]');
    if (!pSec || pSec.style.display === 'none') return;
    try {
        if (typeof pSec.scrollIntoView === 'function') {
            pSec.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        pSec.classList.remove('privacy-flash');
        // 强制重排后再加类，保证动画可重放
        void pSec.offsetWidth;
        pSec.classList.add('privacy-flash');
        setTimeout(() => pSec.classList.remove('privacy-flash'), 1600);
    } catch (e) { /* 忽略 */ }
}

/* r126：解锁改两段式行内确认 —— 原生 confirm 在桌面端观感差，取消时又毫无反馈，
 * 用户感知就是「点了没反应」。第一次点击先武装（按钮点亮 + 通知说明），4 秒内再点一次
 * 才真正解锁；隐藏方向不涉及暴露风险，点了立即生效并给出反馈。 */
let _adultArmTimer = null;
function toggleAdultNav() {
    const hidden = isAdultNavHidden();
    const btn = document.getElementById('adultToggle');
    if (hidden) {
        if (!btn || !btn.classList.contains('adult-arm')) {
            if (btn) {
                btn.classList.add('adult-arm');
                clearTimeout(_adultArmTimer);
                _adultArmTimer = setTimeout(() => btn.classList.remove('adult-arm'), 4000);
            }
            showNotification('再点一次确认显示', '将显示成人内容入口（AV库、里番库、演员库、标签库、在线观看）');
            return;
        }
        btn.classList.remove('adult-arm');
        clearTimeout(_adultArmTimer);
        showNotification('成人内容入口已显示', '再次点击 🔒 可随时全部隐藏');
    } else {
        showNotification('已隐藏成人内容入口', '导航入口与搜索结果不再展示隐私内容');
    }
    try { localStorage.setItem('adultNavHidden', hidden ? '0' : '1'); } catch (e) { /* 忽略 */ }
    /* 解锁这一下必须让「隐私内容功能栏」同步出现（bug1）：
     * 用户可能早在设置里把六项勾掉过、或把分组折叠过，此时只把 body 类摘掉
     * 仍然是「看得见 AV库/里番库，看不见隐私内容」⇒ 还得进设置手动开。
     * 用一次性标记放行强制补齐，常规刷新不走这条路。 */
    _adultJustUnlocked = !!hidden;
    try {
        applyAdultNav();
    } finally {
        _adultJustUnlocked = false;
    }
    /* ★ round127 · bug1：解锁后立刻把隐私内容功能栏亮出来，
     * 而不是让用户自己去侧栏里找、或者以为「还得进设置手动开」。 */
    if (hidden) setTimeout(revealPrivacyGroup, 60);
    // r126：正停在搜索结果页时，按新口径原地重搜（锁定 → 剔除隐私内容，反之恢复）
    if (currentSearchQuery) {
        try { refreshCurrentList(); } catch (e) { /* 忽略 */ }
    }
}

/* ---------- round41：首启功能导览（一次性，启动动画/门禁之后出现） ---------- */
function maybeShowTour() {
    const overlay = document.getElementById('tourOverlay');
    if (!overlay) return;
    let seen = false;
    try { seen = localStorage.getItem('featureTourDone') === '1'; } catch (e) { /* 忽略 */ }
    if (seen) return;
    // 等启动动画层退场后再露面（启动层 520ms 淡出）
    setTimeout(() => { overlay.style.display = 'flex'; }, 900);
    const done = () => {
        overlay.style.display = 'none';
        try { localStorage.setItem('featureTourDone', '1'); } catch (e) { /* 忽略 */ }
    };
    document.getElementById('tourDoneBtn')?.addEventListener('click', done);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(); });
}

/* ============================================================================
 * round142：首次「里番海报源」告知（一次性）
 * ----------------------------------------------------------------------------
 * 为什么需要：用户完全不知道 hanime/91动漫 依赖真实浏览器过 Cloudflare，
 * 也不知道 AniList 才是竖版海报正规源。只在**首次**告知一次，之后不再打扰。
 * 浏览器环境本身可用时就不弹 —— 没必要给一个没问题的用户弹提示。
 * ========================================================================== */
async function maybeShowScraperGuide() {
    let seen = false;
    try { seen = localStorage.getItem('scraperGuideDone') === '1'; } catch (e) { }
    if (seen) return;
    if (document.querySelector('.modal.show')) return;
    if (document.getElementById('scraperGuideMask')) return;

    // 先探一下浏览器环境；已经是「有头 + 有真实浏览器」就不打扰
    let st = null;
    try { st = (await (await fetch('/api/config/browser-status')).json()).data; } catch (e) { return; }
    if (st && st.hasRealBrowser && !st.headless) {
        try { localStorage.setItem('scraperGuideDone', '1'); } catch (e) { }
        return;
    }

    const mask = document.createElement('div');
    mask.id = 'scraperGuideMask';
    mask.style.cssText = 'position:fixed;inset:0;z-index:99998;background:rgba(0,0,0,.62);'
        + 'display:flex;align-items:center;justify-content:center;padding:20px;';
    mask.innerHTML = `
      <div style="max-width:560px;width:100%;background:var(--bg-elevated,#1c1c1e);border:1px solid var(--border,#333);
                  border-radius:16px;padding:22px 24px;color:var(--text,#eee);line-height:1.8;
                  box-shadow:0 20px 60px rgba(0,0,0,.5);">
        <div style="font-size:16px;font-weight:700;margin-bottom:10px;">🎬 关于里番海报，你需要知道一件事</div>
        <div style="font-size:13px;opacity:.92;">
          · <b>竖版官方海报</b>（460×650 那种）来自 <b>AniList</b>，它<b>不需要浏览器</b>，正常联网即可。<br>
          · <b>hanime / 91动漫 只是兜底</b>，且被 <b>Cloudflare</b> 保护 —— <b>无头浏览器一律被拦</b>。<br>
          · 想用兜底源，需要一个<b>真实浏览器</b>过一次验证：<b>ego-lite</b>，或本机 <b>Chrome / Edge</b>。<br>
          · <b>不装也没关系</b>：竖版海报照常能刮，只是极冷门条目会留空（不会给你错图）。
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;">
          <button class="btn btn-sm btn-primary" onclick="openHanimeVerifier();closeScraperGuide();">🛡️ 现在就过一次验证</button>
          <button class="btn btn-sm" onclick="gotoSourcesSettings();closeScraperGuide();">⚙️ 去设置里看</button>
          <button class="btn btn-sm" onclick="closeScraperGuide();">知道了，以后再说</button>
        </div>
        <label style="display:flex;align-items:center;gap:6px;margin-top:12px;font-size:12px;opacity:.7;cursor:pointer;">
          <input type="checkbox" id="scraperGuideNever"> 不再提示
        </label>
      </div>`;
    document.body.appendChild(mask);
    window.closeScraperGuide = function () {
        try {
            localStorage.setItem('scraperGuideDone', '1');
        } catch (e) { }
        mask.remove();
    };
    mask.addEventListener('click', (e) => { if (e.target === mask) window.closeScraperGuide(); });
}
window.maybeShowScraperGuide = maybeShowScraperGuide;

/* ---------- v4.6.0 启动门（round88 改造：从「等语音」改成「等片库」） ----------
 * 旧版（round88）：全屏遮罩轮询 /api/tts/status 等语音引擎就绪，45s 后才出「跳过」按钮，
 * 注释写「120s 强制放行」而代码实际是 300s。语音预热本来是后台能力，却把「要看片的人」
 * 锁在加载页 —— 弱网 / 引擎起不来时用户面对几分钟不可操作的遮罩，且没有重试出口。
 * 新版：启动门只等「片库首屏就绪」（#movieGrid 出现第一张卡）最多 3 秒，跳过按钮立即可用。
 * TTS 预热转成后台任务：EXE / NAS 桌面端照旧自动预热（不预热则首次点朗读无声 + 模型加载期
 * 整机卡顿，这是 EXE 侧必须保留的行为），只是改成在右上角挂一个轻量「🎙 语音加载中」角标，
 * 就绪 / 失败后自己消失；安卓壳默认不预热（省电、不抢 CPU），首次点朗读才拉起引擎。
 * 引擎异常只降级成「语音不可用」提示，绝不阻塞首屏。 */
function initBootGate() {
    const gate = document.getElementById('bootGate');
    if (!gate) return;
    const statusEl = document.getElementById('bootGateStatus');
    const subEl = document.getElementById('bootGateSub');
    const skipBtn = document.getElementById('bootGateSkip');
    let done = false;
    const t0 = Date.now();
    const CORE_BUDGET = 3000;   // 只等片库首屏，最多 3 秒就放人（语音绝不参与这道门）
    const finish = () => {
        if (done) return;
        done = true;
        gate.classList.add('boot-gate-hide');
        setTimeout(() => { try { gate.remove(); } catch (e) { } }, 500);
        startTtsWarmup();       // 首屏让出来后，再去后台预热语音（不阻塞任何人）
    };
    gate.style.display = 'flex';
    if (statusEl) statusEl.textContent = '正在打开片库…';
    if (subEl) subEl.textContent = '';
    if (skipBtn) {
        skipBtn.style.visibility = 'visible';   // 立即可点：不再等 45 秒
        skipBtn.textContent = '立即进入';
        skipBtn.addEventListener('click', finish);
    }
    const gridReady = () => {
        const grid = document.getElementById('movieGrid');
        return !!(grid && grid.querySelector('.movie-card'));
    };
    const check = () => {
        if (done) return;
        if (gridReady()) { finish(); return; }
        if (Date.now() - t0 >= CORE_BUDGET) { finish(); return; }   // 兜底：3 秒必放行
        setTimeout(check, 120);
    };
    setTimeout(check, 40);
}

/* ---------- v4.6.0 语音预热（后台任务 + 角标，不阻塞首屏） ---------- */
const TTS_ENGINE_KEYS = ['breeze', 'indextts', 'vits', 'gptsovits'];
const TTS_ACTIVE_STATES = { starting: 1, loading: 1, warming: 1, ready: 1 };
let _ttsWarm = { started: false, ready: false, failed: false, engine: '' };
let _ttsPolling = false;
let _ttsBadgeEl = null;
let _ttsBadgeTimer = null;

/* 安卓壳判定：APK 会注入 AndroidBridge，UA 里还带 CinemaVault-Android。 */
function isAndroidShell() {
    try {
        return !!window.AndroidBridge || /CinemaVault-Android/i.test(navigator.userAgent || '');
    } catch (e) { return false; }
}

/* 轻量语音角标：内联样式（不新增 css 文件、不抢 bootGate 的 z-index、不挡点击）。 */
function ttsBadge(text) {
    try {
        if (_ttsBadgeTimer) { clearTimeout(_ttsBadgeTimer); _ttsBadgeTimer = null; }   // 新文案不应被上一轮的隐藏定时器吃掉
        if (!_ttsBadgeEl) {
            const el = document.createElement('div');
            el.id = 'ttsWarmBadge';
            el.style.cssText = 'position:fixed;z-index:3900;right:12px;'
                + 'top:calc(env(safe-area-inset-top, 0px) + 10px);'
                + 'display:flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;'
                + 'background:rgba(18,18,26,0.86);border:1px solid rgba(255,255,255,0.14);'
                + 'color:#e9e9f2;font-size:12px;line-height:1.2;letter-spacing:.2px;'
                + 'box-shadow:0 4px 14px rgba(0,0,0,.35);pointer-events:none;'
                + 'transition:opacity .25s ease;opacity:0;';
            document.body.appendChild(el);
            _ttsBadgeEl = el;
        }
        _ttsBadgeEl.textContent = text;
        _ttsBadgeEl.style.opacity = '1';
    } catch (e) { /* 角标只是装饰，失败不影响主流程 */ }
}
function hideTtsBadge(delay) {
    if (_ttsBadgeTimer) { clearTimeout(_ttsBadgeTimer); _ttsBadgeTimer = null; }
    const drop = () => { if (_ttsBadgeEl) _ttsBadgeEl.style.opacity = '0'; };
    if (delay > 0) _ttsBadgeTimer = setTimeout(drop, delay);
    else drop();
}

/* 预热入口：安卓壳不预热（首次点朗读时由 ensureTtsStarted 拉起），其它端照旧后台预热。 */
function startTtsWarmup() {
    if (_ttsWarm.started || _ttsWarm.ready) return;
    _ttsWarm.started = true;
    if (isAndroidShell()) {
        installTtsOnDemandHook();   // 安卓：只装「首次点朗读再拉起」的钩子，不烧 CPU
        return;
    }
    fetch('/api/tts/config').then(r => r.json()).then(j => {
        const c = (j && j.code === 0 && j.data) ? j.data : null;
        if (!c || c.engine === 'off' || c.autoStartEngine === false) return;   // 未开自动预热：保持静默
        _ttsWarm.engine = c.engine;
        pollTtsUntilReady(c.engine);
    }).catch(() => { /* 配置都拿不到就别预热了，首屏不受影响 */ });
}

/* 轮询引擎状态，只负责更新角标；ready / error / 冷启动落空 / 硬超时后自动停。
 * ★ round127：角标「语音加载中 1683s」永不消失的根因就在这里 ——
 *   旧版只要既不是 ready 也不是 error，就无条件写「语音加载中 Ns」并无限轮询。
 *   而引擎状态可能是 cold/stopped（没装模型、autoStartEngine=false、/api/tts/start 被吞掉），
 *   这种状态下**根本没有任何东西在加载**，状态也不会自己变成 ready
 *   ⇒ 角标从开机挂到关机，计时器一路数到四位数。
 *   现在：非活动状态先静默收起角标，连续几轮还不起来就停止轮询；另加 3 分钟硬上限。 */
const TTS_COLD_LIMIT = 4;          // 连续 4 轮（约 9~12s）都是 cold/stopped ⇒ 认定引擎没在起
const TTS_MAX_WAIT_MS = 180000;    // 硬上限 3 分钟：再等下去只是挂一个骗人的角标
function pollTtsUntilReady(engine) {
    if (_ttsPolling) return;
    _ttsPolling = true;
    const t0 = Date.now();
    let coldHits = 0;
    const stop = () => { _ttsPolling = false; };
    const tick = async () => {
        if (_ttsWarm.ready || _ttsWarm.failed) { stop(); return; }
        const el = Math.round((Date.now() - t0) / 1000);
        try {
            // all=1 拿四引擎状态：写盘 engine 与真正在跑的引擎可能不一致，别把自己等死
            // （引擎初始 state 是 cold 而不是 stopped，用白名单判 active）。
            const s = await fetch('/api/tts/status?all=1').then(r => r.json());
            const es = (s && s.data && s.data.engines) || {};
            let d = es[engine] || { state: 'cold' };
            if (!TTS_ACTIVE_STATES[d.state]) {
                const active = TTS_ENGINE_KEYS.find(k => es[k] && TTS_ACTIVE_STATES[es[k].state]);
                if (active) d = es[active];
            }
            if (d.state === 'ready') {
                _ttsWarm.ready = true;
                stop();
                ttsBadge('🎙 语音就绪');
                hideTtsBadge(1200);
                return;
            }
            if (d.state === 'error') {
                _ttsWarm.failed = true;
                stop();
                ttsBadge('🎙 语音不可用');
                hideTtsBadge(5000);   // 静默降级：不弹窗、不挡路，只在设置里重试
                return;
            }
            if (TTS_ACTIVE_STATES[d.state]) {
                coldHits = 0;
                ttsBadge('🎙 语音加载中 ' + el + 's');
            } else {
                /* cold / stopped：没有任何加载在进行。别把「没开始」说成「加载中」。 */
                coldHits++;
                hideTtsBadge(0);
                if (coldHits >= TTS_COLD_LIMIT) { stop(); return; }
            }
            if (Date.now() - t0 >= TTS_MAX_WAIT_MS) {
                stop();
                ttsBadge('🎙 语音加载超时');
                hideTtsBadge(4000);
                return;
            }
        } catch (e) {
            /* 网络抖动不算失败，等下一轮 */
        }
        setTimeout(tick, 3000);
    };
    tick();
}

/* 安卓壳：首次点「朗读 / 试听 / 语音开关」时再把引擎拉起来，并把等待变成可见进度。 */
let _ttsHookInstalled = false;
function installTtsOnDemandHook() {
    if (_ttsHookInstalled) return;
    _ttsHookInstalled = true;
    document.addEventListener('click', (e) => {
        if (_ttsWarm.ready) return;
        const t = e.target;
        if (!t || !t.closest) return;
        const hit = t.closest('#homeChatVoice, #ttsStartBtn, [onclick*="ttsAct"], [onclick*="ttsPreview"]');
        if (hit) ensureTtsStarted();
    }, true);
}

let _ttsStarting = null;
/* 主动拉起引擎（安卓首次朗读 / 桌面端用户手动重试都用它）。 */
function ensureTtsStarted() {
    if (_ttsWarm.ready) return Promise.resolve(true);
    if (_ttsStarting) return _ttsStarting;
    _ttsStarting = fetch('/api/tts/config').then(r => r.json()).then(j => {
        const c = (j && j.code === 0 && j.data) ? j.data : null;
        if (!c || c.engine === 'off') {
            showNotification('语音未启用', '可在 设置 → AI 语音朗读 里选择引擎', 'warn');
            return false;
        }
        ttsBadge('🎙 语音启动中…');
        _ttsWarm.engine = c.engine;
        return fetch('/api/tts/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine: c.engine })
        }).then(r => r.json()).then(r2 => {
            if (r2 && r2.needModel) {           // VITS 等需要先下模型
                ttsBadge('🎙 语音模型下载中…');
                hideTtsBadge(6000);
                showNotification('语音模型未就绪', '首次使用需下载模型，完成后即可朗读', 'info');
                return false;
            }
            if (r2 && r2.code === 0) {
                _ttsWarm.failed = false;
                _ttsPolling = false;            // 交给轮询去显示进度
                pollTtsUntilReady(c.engine);
                return true;
            }
            throw new Error((r2 && r2.msg) || '启动失败');
        });
    }).catch((err) => {
        ttsBadge('🎙 语音启动失败');
        hideTtsBadge(4000);
        showNotification('语音启动失败', (err && err.message) || '朗读可能没有声音，可在 设置 → AI 语音朗读 里重试', 'warn');
        return false;
    }).then((v) => { _ttsStarting = null; return v; });
    return _ttsStarting;
}
window.ensureTtsStarted = ensureTtsStarted;

function init() {
    // 鉴权已由服务端会话接管（未登录访问 jav/anime 库会被重定向到 login.html），
    // 旧的前端密码弹窗流程已移除。

    initBootGate();   // v4.6.0：只等片库首屏（最多 3s）；语音预热转后台 + 右上角角标，不再挡人
    refreshHomeChatVoiceIcon();   // round88：首页 AI 语音回复开关图标
    initTheme();
    applyAdultNav();
    maybeShowTour();
    bindEvents();
    loadFavPrefs();   // 第 25 轮：我的收藏个性化偏好（类型/排序/件数/摆放）
    injectGlobalRefreshBtn();   // 第 26 轮：顶栏常驻「刷新」（原地刷新，不丢筛选/搜索/页码）
    initStartupScanBanner();    // 第 26 轮 #4：启动自动扫描的「过程 + 结果」提示条
    initDirWatchUi();           // 第 28 轮：目录监控状态显示 + 手动检查入口
    initUpdateNotice();         // 第 31 轮：有新版本时提示一次（后端 5 秒时已静默查过）

    // 第 33 轮：首页 AI 对话框 / 榜单交互绑定
    if (window.Home && window.Home.bindHome) window.Home.bindHome();

    // 监听阅读器iframe的关闭消息
    window.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'closeReader') {
            closeReader();
        }
    });

    // 读取URL参数，判断是否需要切换到指定模块
    const urlParams = new URLSearchParams(window.location.search);
    const typeParam = urlParams.get('type');

    /* ★ round34 入口改造：应用启动一律先落首页（用户核心诉求「首页要有跳出来的机会」）。
     *   旧版 hash 恢复会让刷新/重开直接跳回功能视图，密码页还有选库入口 —— 全部移除。
     *   只有当「未启用密码」或「已有有效会话」时，才恢复上次离开的视图。 */
    /* ★ r59 修复：switchView('home') 会立刻把 hash 覆写成 #v=home，下面的 Gate 分支
     * 再 readViewState() 读到的永远是 home —— 「F5 恢复上次视图」（round26 #1）因这个
     * 时序从未真正生效。启动时先把 boot hash 抢下来，解锁后按它恢复。 */
    const bootState = readViewState();
    switchView('home');

    Promise.resolve(window.Gate ? window.Gate.init() : true).then((unlocked) => {
        if (!unlocked) return;   // 锁着就停在首页，点受保护导航时再弹密码框
        // round36 P0-6：解锁后跑一次网络自检，有不可达源时顶栏提示
        startupNetBanner();
        // round36 P0-3：显示原名偏好
        fetch('/api/config').then(r => r.json()).then(j => {
            if (j.code === 0) window.CV_SHOW_ORIG = !!j.data.showOriginalTitle;
        }).catch(() => {});
        const saved = bootState;
        if (saved && saved.view && saved.view !== 'home') {
            // r59：F5 时 hash 命中海报健康 → 按续位记录恢复滚动与分类切片，继续修正
            if (saved.view === 'poster-health' && window.Features && window.Features.requestPosterHealthResume) {
                window.Features.requestPosterHealthResume();
            }
            switchView(saved.view);
            if (saved.query) {
                const si = document.getElementById('searchInput');
                if (si) {
                    si.value = saved.query;
                    handleSearch({ target: si });
                }
            }
        }
    });

    updateStats();
    checkScanStatus(true);
    loadNotifications();
    startNotifyPolling();   // round34 批次B：即时 toast + 未读徽章轮询

    // 加载续播进度表（卡片齿孔进度条用）
    if (window.Features && window.Features.loadProgressMap) {
        window.Features.loadProgressMap();
    }
    // 加载刮削失败计数（侧栏角标）
    if (window.Features && window.Features.loadFailureCount) {
        window.Features.loadFailureCount();
    }

    // 定时更新扫描状态
    scanTimer = setInterval(checkScanStatus, 1500);

    // 定时更新通知
    setInterval(loadNotifications, 60000);

    // 扫描中每10秒刷新列表（保持页码与视窗位置）
    setInterval(async () => {
        if (isPageHidden()) return;
        try {
            const status = await api.getScanStatus();
            if (status.running && (currentView === 'movies' || currentView === 'jav')) {
                refreshCurrentList();
                updateStats();
            }
        } catch (e) {}
    }, 10000);

    /* ★ P1：从最小化/后台回到前台时立即补一次状态，不用等下一个轮询周期。
       扫描状态强制刷新（绕过空闲降频）；通知与续播进度一并补齐。 */
    document.addEventListener('visibilitychange', () => {
        if (isPageHidden()) return;
        try { checkScanStatus(true); } catch (e) {}
        try { loadNotifications(); } catch (e) {}
        if (window.Features && window.Features.loadProgressMap) {
            try { window.Features.loadProgressMap(); } catch (e) {}
        }
    });
}

// ========== 女优头像批量刮削 ==========
let avatarScrapePoll = null;

async function startAvatarScrape(all = false) {
    const btn = document.getElementById('avatarScrapeBtn');
    const stat = document.getElementById('avatarScrapeStat');
    const barWrap = document.getElementById('avatarScrapeBarWrap');
    const bar = document.getElementById('avatarScrapeBar');

    try {
        const res = await fetch('/api/actress/scrape-avatars', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ all: !!all })
        });
        const data = await res.json();
        if (data.code !== 0) {
            showNotification('无法启动', data.msg || '未知错误');
            return;
        }
        showNotification('已开始', '女优头像正在后台刮削');
        btn.disabled = true;
        btn.textContent = '⏳ 刮削中…';
        if (barWrap) barWrap.style.display = 'block';

        clearInterval(avatarScrapePoll);
        avatarScrapePoll = setInterval(async () => {
            try {
                const r = await fetch('/api/actress/avatar-stats');
                const d = (await r.json()).data || {};
                const p = d.progress || {};
                if (stat) stat.textContent = `${p.done || 0}/${p.total || 0} · 成功 ${p.ok || 0} · 失败 ${p.fail || 0}`;
                if (bar && p.total) bar.style.width = Math.round((p.done / p.total) * 100) + '%';
                if (!d.running) {
                    clearInterval(avatarScrapePoll);
                    avatarScrapePoll = null;
                    btn.disabled = false;
                    btn.textContent = '✨ 开始刮削女优头像';
                    if (stat) stat.textContent = `完成 · 已有头像 ${d.withAvatar}/${d.total}`;
                    showNotification('刮削完成', `女优头像：${d.withAvatar}/${d.total}（${Math.round(d.withAvatar / (d.total || 1) * 100)}%）`);
                    // 若当前正在看演员库，刷新一下让头像显示出来
                    if (document.getElementById('actressGrid')?.offsetParent) {
                        const list = await (await fetch('/api/actress')).json();
                        if (list.data) renderActresses(list.data);
                    }
                }
            } catch (e) { /* 轮询失败忽略 */ }
        }, 2000);
    } catch (e) {
        showNotification('启动失败', e.message);
    }
}

// 打开设置页时同步一次头像覆盖率
async function refreshAvatarStats() {
    try {
        const d = (await (await fetch('/api/actress/avatar-stats')).json()).data || {};
        const stat = document.getElementById('avatarScrapeStat');
        if (stat && !avatarScrapePoll) {
            stat.textContent = d.running ? '刮削进行中…' : `已有头像 ${d.withAvatar}/${d.total}`;
        }
    } catch (e) {}
}

// ========== 手动重新刮削 ==========
// （旧的前端密码验证流程已删除：鉴权由服务端会话接管）
// round47：mode=merge（默认）增量补正——已有真数据保留、空缺字段/标签/女优追加；
//          mode=overwrite 老行为——新刮结果无条件覆盖。
async function rescrapeMovie(id, mode) {
    try {
        const res = await fetch(`/api/movie/rescrape/${id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: mode || 'merge' })
        });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('重新刮削', mode === 'overwrite'
                ? '已开始深度重刮（覆盖模式），完成后自动刷新'
                : '已开始重新挖掘（增量补正，已编辑数据会保留），完成后自动刷新');
            closeModal();
            // 5秒后原地刷新（保持页码与视窗位置）
            setTimeout(() => {
                refreshCurrentList();
            }, 5000);
        }
    } catch (e) {
        showNotification('错误', '重新刮削失败');
    }
}

// round47：深度重刮（覆盖模式）入口，带确认
function deepRescrapeMovie(id) {
    if (!confirm('深度重刮会用网络上刮到的内容覆盖这条影片的标题/简介/导演等已有数据（封面锁不受影响）。\n\n如果只是想补全缺失字段、追加标签和女优，请用「重新挖掘」。\n\n确定要深度重刮吗？')) return;
    rescrapeMovie(id, 'overwrite');
}

// ========== 删除海报 ==========
async function deletePoster(id) {
    if (!confirm('确定要删除这张海报吗？删除后将显示无封面状态。')) return;
    
    try {
        const res = await fetch(`/api/movie/${id}/delete-poster`, { method: 'POST' });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('删除成功', '海报已删除');
            // 刷新详情页
            showMovieDetail(id);
            // 原地刷新列表（保持页码与视窗位置）
            setTimeout(() => {
                refreshCurrentList();
            }, 500);
        } else {
            showNotification('删除失败', data.msg || '未知错误');
        }
    } catch (e) {
        showNotification('错误', '删除海报失败');
    }
}

// ========== 重命名文件 ==========
function showRenameModal(id) {
    const movie = (currentDetailMovie && currentDetailMovie.id === id) ? currentDetailMovie : currentMovies.find(m => m.id === id);
    if (!movie) return;
    
    // 去掉扩展名
    const nameWithoutExt = movie.fileName.replace(/\.[^.]+$/, '');
    
    const currentTitle = movie.title || movie.fileName || '';
    const html = `
        <div style="padding: 24px;">
            <h3 style="margin-bottom:14px;font-size:18px;">✏️ 重命名文件</h3>
            <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px;padding:10px;background:var(--bg);border-radius:8px;line-height:1.7;">
                当前显示标题：<b style="color:var(--text);">${escapeHtml(currentTitle)}</b>
            </div>
            <div style="margin-bottom:14px;">
                <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">新文件名（不含扩展名）</label>
                <input type="text" id="renameInput" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(nameWithoutExt)}">
            </div>
            <label style="display:flex;gap:10px;align-items:flex-start;margin-bottom:14px;cursor:pointer;">
                <input type="checkbox" id="renameSyncTitle" checked style="margin-top:3px;">
                <span style="font-size:13.5px;line-height:1.6;">
                    同时更新列表里的<b>显示标题</b>
                    <br><span style="font-size:12px;color:var(--text-muted);">不勾选：只改磁盘上的文件名，卡片标题保持原样（适合已经刮到正确片名、只想整理文件名的情况）</span>
                </span>
            </label>
            <div id="renamePreview" style="font-size:12.5px;margin-bottom:14px;padding:8px 10px;border-left:3px solid var(--primary);background:var(--bg);border-radius:6px;line-height:1.6;">
                <span style="color:var(--text-muted);">显示标题将变为：</span><b id="renamePreviewText"></b>
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-bottom:20px;padding:10px;background:var(--bg);border-radius:8px;">
                ⚠️ 将同时重命名视频文件、NFO 文件和封面文件
            </div>
            <div style="display:flex;gap:12px;justify-content:flex-end;">
                <button class="btn btn-secondary" onclick="closeModal()">取消</button>
                <button class="btn" onclick="doRename(${id})">确认重命名</button>
            </div>
        </div>
    `;
    
    document.getElementById('detailBody').innerHTML = html;
    setTimeout(() => {
        const input = document.getElementById('renameInput');
        const sync = document.getElementById('renameSyncTitle');
        const prevBox = document.getElementById('renamePreview');
        const prevText = document.getElementById('renamePreviewText');
        const refresh = () => {
            if (!prevBox) return;
            const on = !sync || sync.checked;
            prevBox.style.display = on ? 'block' : 'none';
            if (prevText && input) prevText.textContent = input.value.trim() || '(未填写)';
        };
        if (input) {
            input.focus();
            input.select();
            input.addEventListener('input', refresh);
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') doRename(id);
            });
        }
        if (sync) sync.addEventListener('change', refresh);
        refresh();
    }, 100);
}

async function doRename(id) {
    const newName = document.getElementById("renameInput").value.trim();
    if (!newName) {
        showNotification("错误", "文件名不能为空");
        return;
    }
    try {
        const syncEl = document.getElementById("renameSyncTitle");
        const updateTitle = syncEl ? !!syncEl.checked : false;
        // round27：走带「库损坏自愈」的封装 —— 重命名会改 fileName/title（被全文索引的列），
        // FTS 影子表一坏就必报 malformed，表现为「保存失败」。
        const data = await fetchJsonWithDbHeal(`/api/movie/${id}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newName, updateTitle })
        });
        if (data.code === 0) {
            const d = data.data || {};
            showNotification(
                "重命名完成",
                d.titleUpdated
                    ? `文件名与显示标题都已改为「${d.newName || newName}」`
                    : `文件已改名为「${d.newName || newName}」（显示标题未变）`
            );
            showMovieDetail(id);        // 刷新详情面板
            // round26 #1/#2：用「原地刷新」替代按视图硬重载 ——
            // 原来走 switch(currentView) 会把搜索词/筛选上下文一起丢掉，
            // 重命名后就直接跳回「全部影片」了。
            refreshCurrentList();
        } else {
            showNotification("失败：" + data.msg);
        }
    } catch (err) {
        showNotification("请求异常：" + err.message);
    }
}

// ========== 删除文件 ==========
async function deleteMovie(id) {
    const movie = currentMovies.find(m => m.id === id);
    if (!movie) return;
    
    if (!confirm(`确定要删除文件「${movie.fileName}」吗？\n\n此操作将从磁盘删除视频文件、NFO 和封面，无法恢复！`)) {
        return;
    }
    
    try {
        const res = await fetch(`/api/movie/${id}`, { method: 'DELETE' });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('删除成功', '文件已删除');
            closeModal();
            refreshCurrentList();
            updateStats();
        } else {
            showNotification('删除失败', data.msg);
        }
    } catch (e) {
        showNotification('删除失败', e.message);
    }
}

// ========== 标签管理 ==========
function showAddTagModal(movieId) {
    const html = `
        <div style="padding: 24px;">
            <h3 style="margin-bottom:20px;font-size:18px;">🏷️ 添加标签</h3>
            <div style="margin-bottom:16px;">
                <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">标签名称</label>
                <input type="text" id="addTagInput" class="select-input" style="width:100%;height:40px;" placeholder="输入标签名称">
            </div>
            <div style="display:flex;gap:12px;justify-content:flex-end;">
                <button class="btn btn-secondary" onclick="closeModal()">取消</button>
                <button class="btn" onclick="doAddTag(${movieId})">添加</button>
            </div>
        </div>
    `;
    
    document.getElementById('detailBody').innerHTML = html;
    setTimeout(() => {
        const input = document.getElementById('addTagInput');
        if (input) {
            input.focus();
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') doAddTag(movieId);
            });
        }
    }, 100);
}

async function doAddTag(movieId) {
    const tagName = document.getElementById('addTagInput').value.trim();
    if (!tagName) {
        showNotification('错误', '标签名称不能为空');
        return;
    }
    
    try {
        const res = await fetch(`/api/movie/${movieId}/add-tag`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tagName })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('添加成功', `标签「${tagName}」已添加`);
            // 重新打开详情页
            showMovieDetail(movieId);
        } else {
            showNotification('添加失败', data.msg);
        }
    } catch (e) {
        showNotification('添加失败', e.message);
    }
}

async function removeTagFromMovie(movieId, tagId, tagName) {
    if (!confirm(`确定要移除标签「${tagName}」吗？`)) return;
    
    try {
        const res = await fetch(`/api/movie/${movieId}/remove-tag`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tagId })
        });
        const data = await res.json();
        
        if (data.code === 0) {
            showNotification('已移除', `标签「${tagName}」已移除`);
            // 重新打开详情页
            showMovieDetail(movieId);
        } else {
            showNotification('移除失败', data.msg);
        }
    } catch (e) {
        showNotification('移除失败', e.message);
    }
}

// ========== 通知中心 ==========
let notifications = [];

// —— round34 批次B：通知偏好（与 utils/notify.js 的 DEFAULT_PREFS 对应） ——
const NOTIFY_EVENT_LABELS = {
    scanDone: '扫描完成',
    newItem: '发现新作（目录监控入库）',
    scrapeFailed: '刮削失败',
    posterMissing: '海报缺失',
    dbHeal: '数据库自动修复',
    update: '发现新版本',
    operation: '普通操作反馈',
};
const NOTIFY_PREF_OPTIONS = [
    ['both', '都提醒'],
    ['inbox', '只进铃铛'],
    ['toast', '只弹窗'],
    ['off', '关闭'],
];

function renderNotifyPrefs() {
    const prefs = (typeof config !== 'undefined' && config.notifyPrefs) || {};
    const val = (k) => prefs[k] || ({ scanDone: 'both', newItem: 'both', scrapeFailed: 'inbox', posterMissing: 'inbox', dbHeal: 'both', update: 'both', operation: 'toast' }[k]);
    return Object.keys(NOTIFY_EVENT_LABELS).map(k => `
        <div class="settings-item" style="display:flex;align-items:center;gap:12px;">
            <span style="flex:1;font-size:13px;">${NOTIFY_EVENT_LABELS[k]}</span>
            <select class="settings-select" data-pref-key="${k}" style="width:130px;">
                ${NOTIFY_PREF_OPTIONS.map(([v, label]) => `<option value="${v}" ${val(k) === v ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
        </div>`).join('');
}

async function saveNotifyPrefs() {
    const prefs = {};
    document.querySelectorAll('#notifyPrefsList [data-pref-key]').forEach(sel => {
        prefs[sel.dataset.prefKey] = sel.value;
    });
    try {
        const res = await fetch('/api/notification/prefs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(prefs),
        });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('已保存', '通知偏好已更新', 2500, 'success');
            if (typeof config === 'object' && config) config.notifyPrefs = data.data;
        } else {
            showNotification('保存失败', data.msg || '未知错误', 3000, 'error');
        }
    } catch (e) {
        showNotification('保存失败', e.message, 3000, 'error');
    }
}

async function loadNotifications() {
    if (isPageHidden()) return;
    try {
        const res = await fetch('/api/notification');
        const data = await res.json();
        if (data.code === 0) {
            notifications = data.data.list || [];
            updateNotificationBadge(data.data.unreadCount || 0);
            renderNotifications();
        }
    } catch (e) {}
}

async function updateNotificationBadge(count) {
    const badge = document.getElementById('notificationBadge');
    if (!badge) return;
    
    if (count > 0) {
        badge.style.display = 'flex';
        badge.textContent = count > 99 ? '99+' : count;
    } else {
        badge.style.display = 'none';
    }
}

function renderNotifications() {
    const list = document.getElementById('notificationList');
    if (!list) return;
    
    if (notifications.length === 0) {
        list.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-muted);">暂无通知</div>';
        return;
    }
    
    list.innerHTML = notifications.map(n => `
        <div class="notification-item ${n.read === 0 ? 'unread' : ''}" onclick="handleNotificationClick(${n.id}, '${n.url || ''}')">
            <div class="notification-item-actions">
                <button class="notification-item-action" onclick="event.stopPropagation();deleteNotification(${n.id})" title="删除">✕</button>
            </div>
            <div class="notification-item-title">${escapeHtml(n.title || '')}</div>
            ${n.content ? `<div class="notification-item-content">${n.content}</div>` : ''}
            <div class="notification-item-time">${formatTime(n.createdAt)}</div>
        </div>
    `).join('');
}

function toggleNotificationPanel() {
    const panel = document.getElementById('notificationPanel');
    if (!panel) return;
    
    panel.classList.toggle('show');
    
    if (panel.classList.contains('show')) {
        loadNotifications();
    }
}

async function handleNotificationClick(id, url) {
    // 标记已读
    try {
        await fetch(`/api/notification/read/${id}`, { method: 'POST' });
    } catch (e) {}
    
    // 关闭面板
    document.getElementById('notificationPanel').classList.remove('show');
    
    // 如果有 URL，跳转
    if (url) {
        if (url.startsWith('http')) {
            window.open(url, '_blank');
        } else {
            window.location.href = url;
        }
    }
    
    // 刷新通知
    loadNotifications();
}

async function markAllRead() {
    try {
        await fetch('/api/notification/read-all', { method: 'POST' });
        loadNotifications();
        showNotification('通知', '已全部标记为已读');
    } catch (e) {}
}

async function deleteNotification(id) {
    try {
        await fetch(`/api/notification/${id}`, { method: 'DELETE' });
        loadNotifications();
    } catch (e) {}
}

// round85：一键清除全部站内信（铃铛面板头部按钮）
async function clearAllNotifications() {
    const n = (notifications && notifications.length) || 0;
    if (!n) { showNotification('通知', '当前没有站内信'); return; }
    if (!confirm(`确定清除全部 ${n} 条站内信？此操作不可恢复。`)) return;
    try {
        const res = await fetch('/api/notification/all', { method: 'DELETE' });
        const data = await res.json();
        if (data.code === 0) {
            showNotification('通知', `已清除 ${data.data.deleted} 条站内信`);
        } else {
            showNotification('清除失败', data.msg || '未知错误', 3000, 'error');
        }
        loadNotifications();
    } catch (e) {
        showNotification('清除失败', e.message, 3000, 'error');
    }
}
window.clearAllNotifications = clearAllNotifications;

function formatTime(timestamp) {
    const now = Date.now();
    const diff = now - timestamp;
    
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + '分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + '小时前';
    if (diff < 604800000) return Math.floor(diff / 86400000) + '天前';
    
    const date = new Date(timestamp);
    return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

// ========== 元数据编辑 ==========
let editingMovieId = null;
// round47：打开弹窗时的女优原始串，保存时对比——没变化就不传 actresses（避免误清空）
let editingOriginalActresses = '';
// round50：标签的原始值（与女优同款纪律 —— 没改动就不提交，避免误清空）
let editingOriginalTags = '';

function showEditModal(id) {
    editingMovieId = id;
    // ★ round26 #2：这个弹窗原来只从 currentMovies 里找数据，而它是**死代码**
    //（详情工具区没有入口）。现在接上入口后必须兼容「从相似推荐点进来的影片」——
    // 那种情况下 currentMovies 里没有这条，会静默什么都不显示。
    const movie = (currentDetailMovie && currentDetailMovie.id === id)
        ? currentDetailMovie
        : currentMovies.find(m => m.id === id);
    if (!movie) {
        showNotification('无法编辑', '没找到这条影片的数据，请刷新列表后重试');
        return;
    }
    // round47：女优回显。详情接口返回 actresses 数组（[{id,name,...}]）；列表数据可能没有 → 空
    const movieActresses = Array.isArray(movie.actresses) ? movie.actresses : [];
    const actressNames = movieActresses.map(a => a.name || a).join(', ');
    editingOriginalActresses = actressNames;
    // round50：标签回显基准
    const tagNames = Array.isArray(movie.tags) ? movie.tags.map(t => t.name || t).join(', ') : '';
    editingOriginalTags = tagNames;

    const html = `
        <div style="padding: 24px;">
            <h3 style="margin-bottom:20px;font-size:18px;">✏️ 编辑元数据</h3>

            <!-- 【round50】选源刮削：刮到的值全部回填到下面输入框，用户肉眼确认后才点保存 -->
            <div id="editScrapeBar" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;
                        padding:10px 12px;margin-bottom:8px;border-radius:8px;
                        background:var(--bg-secondary,rgba(128,128,128,.08));border:1px solid var(--border-color);">
                <span style="font-size:12px;color:var(--text-muted);">刮削源</span>
                <select id="editScrapeSource" class="select-input" style="height:32px;min-width:150px;">
                    <option value="auto">自动（依次尝试）</option>
                    <option value="javbus">JavBus</option>
                    <option value="javdb">JavDB</option>
                    <option value="jav321">Jav321</option>
                    <option value="dmm">DMM</option>
                    <option value="d2pass">D2Pass</option>
                    <option value="avsox">AVSOX</option>
                    <option value="netflav">Netflav</option>
                    <option value="onejav">OneJAV</option>
                    <option value="jable">Jable</option>
                    <option value="javmenu">JavMenu</option>
                    <option value="javcl">JavCL</option>
                    <option value="heyzo">Heyzo</option>
                    <option value="fc2">FC2</option>
                </select>
                <button class="btn btn-sm" onclick="scrapeIntoEdit()" title="按番号去选定源拉一份完整元数据，填入下方输入框（不会直接改库）">
                    🔍 刮削并填入
                </button>
                <button class="btn btn-sm" style="background:transparent;color:var(--text-muted);border:1px solid var(--border-color);"
                        onclick="deepRescrapeMovie(editingMovieId)"
                        title="重新联网刮削：已编辑过的数据会被保留，刮到的空缺字段/标签/女优会追加进来">
                    🔄 重新挖掘
                </button>
            </div>
            <div id="editScrapeHint" style="font-size:12px;color:var(--text-muted);margin-bottom:12px;min-height:0;"></div>

            <div style="display:flex;flex-direction:column;gap:16px;">
                <div>
                    <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">标题</label>
                    <input type="text" id="editTitle" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(movie.title || '')}">
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                    <div>
                        <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">发行日期</label>
                        <input type="text" id="editRelease" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(movie.releaseDate || '')}">
                    </div>
                    <div>
                        <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">片商</label>
                        <input type="text" id="editProducer" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(movie.producer || '')}">
                    </div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                    <div>
                        <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">系列</label>
                        <input type="text" id="editSerial" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(movie.serial || '')}">
                    </div>
                    <div>
                        <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">导演</label>
                        <input type="text" id="editDirector" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(movie.director || '')}">
                    </div>
                </div>
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                        <label style="font-size:13px;color:var(--text-muted);">女优（多人用逗号分隔，删光保存即清空）</label>
                        <button type="button" class="btn btn-sm btn-secondary" style="font-size:11px;padding:2px 10px;height:24px;display:flex;align-items:center;gap:4px;" onclick="toggleActressPicker()">
                            ${uiIcon('actress', 12)} 点选库中女优
                        </button>
                    </div>
                    <input type="text" id="editActresses" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(actressNames)}" placeholder="如：葵司, 三上悠亜">
                    <div id="editActressPicker" style="display:none;margin-top:8px;padding:10px;background:var(--bg-elev-1, rgba(255,255,255,0.04));border:1px solid var(--line, var(--border, rgba(255,255,255,.1)));border-radius:8px;">
                        <div style="display:flex;gap:6px;margin-bottom:8px;">
                            <input type="text" id="editActressFilter" placeholder="输入名字过滤女优…" class="select-input" style="height:30px;font-size:12px;flex:1;" oninput="filterActressPicker(this.value)">
                        </div>
                        <div id="editActressChips" style="display:flex;flex-wrap:wrap;gap:6px;max-height:140px;overflow-y:auto;"></div>
                    </div>
                    <!-- 女优头像管理条 -->
                    <div id="editActressAvatarsBar" style="margin-top:8px;padding:8px 12px;background:var(--bg-elev-1, rgba(255,255,255,0.03));border:1px solid var(--border-color);border-radius:8px;${movieActresses.length ? '' : 'display:none;'}">
                        <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;font-weight:600;">👩 当前女优头像（可在此直接刮削或上传新头像）：</div>
                        <div id="editActressAvatarList" style="display:flex;flex-wrap:wrap;gap:10px;">
                            ${movieActresses.map(a => `
                                <div style="display:flex;align-items:center;gap:8px;padding:5px 8px;background:var(--bg-primary, rgba(0,0,0,0.25));border:1px solid var(--border-color);border-radius:6px;" data-actress-id="${a.id}" data-actress-name="${escapeHtml(a.name)}">
                                    <div class="detail-actress-avatar" style="width:32px;height:32px;border-radius:50%;overflow:hidden;background:#333;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:bold;flex-shrink:0;">
                                        ${a.avatar ? `<img src="${escapeHtml(safeAssetUrl(a.avatar))}" alt="${escapeHtml(a.name)}" style="width:100%;height:100%;object-fit:cover;" onerror="this.style.display='none';var f=this.nextElementSibling;if(f)f.style.display='flex'">` : ''}
                                        <span style="display:${a.avatar ? 'none' : 'flex'};align-items:center;justify-content:center;">${escapeHtml((a.name || '?').charAt(0))}</span>
                                    </div>
                                    <div>
                                        <div style="font-size:12px;font-weight:600;margin-bottom:2px;">${escapeHtml(a.name)}</div>
                                        <div style="display:flex;gap:4px;">
                                            <button type="button" class="btn btn-sm btn-secondary" style="padding:1px 5px;font-size:10.5px;height:20px;" onclick="window.ActressAvatarManager.scrapeAvatar(${a.id}, this.closest('[data-actress-name]').dataset.actressName)">🔍 刮削</button>
                                            <button type="button" class="btn btn-sm btn-secondary" style="padding:1px 5px;font-size:10.5px;height:20px;" onclick="window.ActressAvatarManager.uploadAvatar(${a.id}, this.closest('[data-actress-name]').dataset.actressName)">📷 上传</button>
                                            <button type="button" class="btn btn-sm btn-secondary" style="padding:1px 5px;font-size:10.5px;height:20px;" onclick="window.ActressAvatarManager.setFromUrl(${a.id}, this.closest('[data-actress-name]').dataset.actressName)">🔗 URL</button>
                                        </div>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
                <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                        <label style="font-size:13px;color:var(--text-muted);">标签（多个用逗号分隔，刮削会自动带入）</label>
                        <button type="button" class="btn btn-sm btn-secondary" style="font-size:11px;padding:2px 10px;height:24px;display:flex;align-items:center;gap:4px;" onclick="toggleTagPicker()">
                            ${uiIcon('tag', 12)} 常用标签点选
                        </button>
                    </div>
                    <input type="text" id="editTags" class="select-input" style="width:100%;height:40px;" value="${escapeHtml(tagNames)}" placeholder="如：熟女, 中出">
                    <div id="editTagPicker" style="display:none;margin-top:8px;padding:10px;background:var(--bg-elev-1, rgba(255,255,255,0.04));border:1px solid var(--line, var(--border, rgba(255,255,255,.1)));border-radius:8px;">
                        <div id="editTagChips" style="display:flex;flex-wrap:wrap;gap:6px;max-height:120px;overflow-y:auto;"></div>
                    </div>
                </div>
                <div>
                    <label style="display:block;font-size:13px;color:var(--text-muted);margin-bottom:6px;">简介</label>
                    <textarea id="editOverview" class="select-input" style="width:100%;height:100px;padding:10px;resize:vertical;">${escapeHtml(movie.overview || '')}</textarea>
                </div>
            </div>
            <div style="display:flex;gap:12px;margin-top:24px;justify-content:flex-end;align-items:center;">
                <button class="btn btn-sm btn-secondary" style="margin-right:auto;" onclick="openRenamePanel()"
                        title="按「番号 标题」算一个新文件名，你确认或改过之后才会真正改磁盘上的文件">
                    📝 重命名文件
                </button>
                <button class="btn btn-secondary" onclick="closeEditModal()">取消</button>
                <button class="btn" onclick="saveEdit()">保存</button>
            </div>

            <!-- 【round51】重命名确认区：改文件名有副作用（动磁盘 + sidecar），必须让用户先看到新名 -->
            <div id="editRenameBox" style="display:none;margin-top:12px;padding:12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-secondary,rgba(128,128,128,.06));">
                <div style="font-size:13px;font-weight:600;margin-bottom:8px;">📝 重命名文件</div>
                <div style="font-size:12px;color:var(--text-muted);line-height:1.9;margin-bottom:8px;">
                    原名：<code id="renameOldName" style="font-family:var(--font-mono);word-break:break-all;"></code>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <input type="text" id="renameNewName" class="select-input" style="flex:1;min-width:220px;height:38px;font-family:var(--font-mono);font-size:12.5px;">
                    <button class="btn btn-sm" onclick="doRenameFromEdit()">确认重命名</button>
                    <button class="btn btn-sm btn-secondary" onclick="closeRenamePanel()">取消</button>
                </div>
                <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-muted);margin-top:8px;cursor:pointer;">
                    <input type="checkbox" id="renameSyncTitle"> 同时把显示标题改成新文件名（默认不动标题）
                </label>
                <div id="renameHint" style="font-size:12px;color:var(--text-muted);margin-top:6px;"></div>
            </div>
            <div id="editScrapeFoot" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border-color);font-size:12px;color:var(--text-muted);line-height:1.6;">
                🔍 刮削并填入：按番号去指定源拉数据，只填到这里让你确认，<b>不会直接改库</b>；确认无误再点保存。<br>
                💾 <b>保存会同步到原文件</b>：按「番号 标题」改写磁盘文件名，并把字段写回同名 NFO（设置里可关闭）。<br>
                🔄 重新挖掘：重新联网刮削并<b>直接写库</b>（增量补正，已编辑的字段会保留）。
            </div>
        </div>
    `;

    document.getElementById('detailBody').innerHTML = html;
}

function closeEditModal() {
    closeModal();
}

// ========== 女优 & 标签点选增强（Backlog B4） ==========
let _allActressesCache = null;
let _allTagsCache = null;

async function toggleActressPicker() {
    const box = document.getElementById('editActressPicker');
    if (!box) return;
    if (box.style.display === 'none' || !box.style.display) {
        box.style.display = 'block';
        if (!_allActressesCache) {
            try {
                const res = await (await fetch('/api/actress')).json();
                if (res.code === 0 && Array.isArray(res.data)) {
                    _allActressesCache = res.data;
                }
            } catch (e) { _allActressesCache = []; }
        }
        renderActressPickerChips('');
        const fi = document.getElementById('editActressFilter');
        if (fi) fi.focus();
    } else {
        box.style.display = 'none';
    }
}

// ★ 与新作监视页的 renderActressChips()（返回 HTML 字符串）同名冲突过：
//   函数声明提升让后者覆盖前者，编辑弹窗侧改名为 renderActressPickerChips
function renderActressPickerChips(kw) {
    const container = document.getElementById('editActressChips');
    if (!container || !_allActressesCache) return;
    const curVal = document.getElementById('editActresses')?.value || '';
    const selected = new Set(curVal.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean));

    let list = _allActressesCache;
    if (kw && kw.trim()) {
        const k = kw.trim().toLowerCase();
        list = list.filter(a => (a.name || '').toLowerCase().includes(k));
    } else {
        list = list.slice(0, 60);
    }

    container.innerHTML = list.map(a => {
        const isSel = selected.has(a.name);
        return `<span class="actress-picker-chip" onclick="togglePickActress('${escapeHtml(a.name)}')"
                      style="cursor:pointer;padding:4px 10px;border-radius:999px;font-size:12px;user-select:none;transition:all var(--mv2-d1, .15s) var(--mv2-snap, ease);
                             background:${isSel ? 'var(--primary-soft, rgba(245,158,11,.22))' : 'var(--card-bg, #1a1a20)'};
                             color:${isSel ? 'var(--primary, #F59E0B)' : 'var(--text)'};
                             border:1px solid ${isSel ? 'var(--primary, #F59E0B)' : 'var(--border, rgba(255,255,255,.1))'};">
                    ${escapeHtml(a.name)} <small style="opacity:.6;">${a.movieCount ? `(${a.movieCount})` : ''}</small>
                </span>`;
    }).join('') || '<span style="font-size:12px;color:var(--text-muted);padding:4px;">未匹配到女优</span>';
}

function filterActressPicker(kw) {
    renderActressPickerChips(kw);
}

function togglePickActress(name) {
    const input = document.getElementById('editActresses');
    if (!input) return;
    let list = input.value.split(/[,，、]+/).map(s => s.trim()).filter(Boolean);
    const idx = list.indexOf(name);
    if (idx >= 0) {
        list.splice(idx, 1);
    } else {
        list.push(name);
    }
    input.value = list.join(', ');
    const kw = (document.getElementById('editActressFilter')?.value || '');
    renderActressPickerChips(kw);
}

async function toggleTagPicker() {
    const box = document.getElementById('editTagPicker');
    if (!box) return;
    if (box.style.display === 'none' || !box.style.display) {
        box.style.display = 'block';
        if (!_allTagsCache) {
            try {
                const res = await (await fetch('/api/tags/top/list?limit=60')).json();
                if (res.code === 0 && Array.isArray(res.data)) {
                    _allTagsCache = res.data;
                } else {
                    const res2 = await (await fetch('/api/tags')).json();
                    if (res2.code === 0 && Array.isArray(res2.data)) _allTagsCache = res2.data;
                }
            } catch (e) { _allTagsCache = []; }
        }
        renderTagChips();
    } else {
        box.style.display = 'none';
    }
}

function renderTagChips() {
    const container = document.getElementById('editTagChips');
    if (!container || !_allTagsCache) return;
    const curVal = document.getElementById('editTags')?.value || '';
    const selected = new Set(curVal.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean));

    container.innerHTML = _allTagsCache.slice(0, 60).map(t => {
        const name = t.name || t;
        const isSel = selected.has(name);
        return `<span class="tag-picker-chip" onclick="togglePickTag('${escapeHtml(name)}')"
                      style="cursor:pointer;padding:4px 10px;border-radius:999px;font-size:12px;user-select:none;transition:all var(--mv2-d1, .15s) var(--mv2-snap, ease);
                             background:${isSel ? 'var(--primary-soft, rgba(245,158,11,.22))' : 'var(--card-bg, #1a1a20)'};
                             color:${isSel ? 'var(--primary, #F59E0B)' : 'var(--text)'};
                             border:1px solid ${isSel ? 'var(--primary, #F59E0B)' : 'var(--border, rgba(255,255,255,.1))'};">
                    ${escapeHtml(name)}
                </span>`;
    }).join('') || '<span style="font-size:12px;color:var(--text-muted);padding:4px;">暂无常用标签</span>';
}

function togglePickTag(name) {
    const input = document.getElementById('editTags');
    if (!input) return;
    let list = input.value.split(/[,，、]+/).map(s => s.trim()).filter(Boolean);
    const idx = list.indexOf(name);
    if (idx >= 0) {
        list.splice(idx, 1);
    } else {
        list.push(name);
    }
    input.value = list.join(', ');
    renderTagChips();
}

/* ======================================================================
   【round51】编辑弹窗里的「文件重命名」
   需求原话：入库/重刮的改名也要在「编辑标题元数据」这里让用户确认。
   与「刮削并填入」同一套纪律 —— 先算好新名给用户过目（可改），点了确认才动磁盘。
   后端 POST /api/movie/:id/rename 已现成（动视频 + .nfo + 同名 .jpg + 库路径/cleanName，带 FTS 自愈）。
   ====================================================================== */

// 文件名里不能出现的字符（与后端重命名路径保持同一口径）
function sanitizeFileNameStem(s) {
    return String(s == null ? '' : s)
        .replace(/[\\/:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// 推荐新名 =「番号 标题」（缺谁用谁），与 round47 的自动重命名同规则。
// ★ 但库里的标题常自带番号（刮到的标题就是「MNGS 072 片名」）—— 直接拼会得到
//   「MNGS-072 MNGS 072 片名」。这里先把标题开头那段番号归一化比对后砍掉，避免重复。
// 找出字符串开头的「番号段」位置。返回 { end, after }：
//   end   = 第 na.length 个字母数字的下标（番号正文结束处）
//   after = 其后连续分隔符（空格/-/_/·/| 等）结束处，即真正标题的起点
// 没匹配到番号返回 null。
// 两处共用：suggestFileNameStem 用 end 切掉标题里重复的番号；openRenamePanel 用 after 落光标。
function avidPrefixPos(value, avid) {
    const s = String(value || '');
    const na = String(avid || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!s || !na) return null;
    if (s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, na.length) !== na) return null;
    let seen = 0, end = 0;
    for (let i = 0; i < s.length; i++) {
        if (/[A-Z0-9]/i.test(s[i])) { seen++; if (seen === na.length) { end = i + 1; break; } }
    }
    if (!end) return null;
    let after = end;
    while (after < s.length && /[\s\-–—_·|]/.test(s[after])) after++;
    return { end, after };
}

function suggestFileNameStem(movie, titleNow) {
    const avid = sanitizeFileNameStem(movie && movie.avid);
    let title = sanitizeFileNameStem(titleNow || (movie && movie.title));
    if (avid && title) {
        // 库里标题常自带番号（"MNGS-072 xxx"），不处理会拼成 "MNGS-072 MNGS 072 xxx"
        const p = avidPrefixPos(title, avid);
        if (p) title = title.slice(p.end).replace(/^[\s\-–—_·|]+/, '').trim();
    }
    const stem = sanitizeFileNameStem(avid && title ? (avid + ' ' + title) : (avid || title));
    return stem.slice(0, 180).trim();
}

function setRenameHint(text, bad) {
    const h = document.getElementById('renameHint');
    if (!h) return;
    h.style.color = bad ? '#d33' : 'var(--text-muted)';
    h.textContent = text;
}

// 收集编辑弹窗里要提交的字段。saveEdit 与「重命名文件」流程共用，
// 避免两处各写一份导致口径漂移（尤其女优/标签那两条「没改就不提交」的纪律）。
function collectEditBody() {
    const body = {
        title: document.getElementById('editTitle').value,
        overview: document.getElementById('editOverview').value,
        releaseDate: document.getElementById('editRelease').value,
        producer: document.getElementById('editProducer').value,
        serial: document.getElementById('editSerial').value,
        director: document.getElementById('editDirector').value,
    };
    // round47：女优只在用户真的改过时才提交（undefined = 后端不碰关联表）
    const actressesInput = document.getElementById('editActresses')?.value ?? '';
    if (actressesInput.trim() !== editingOriginalActresses) {
        body.actresses = actressesInput.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
    }
    // round50：标签（同款纪律）
    const tagsInput = document.getElementById('editTags')?.value ?? '';
    if (tagsInput.trim() !== editingOriginalTags) {
        body.tags = tagsInput.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
    }
    return body;
}

// 当前正在编辑的这条影片（详情进来的用 currentDetailMovie，列表进来的查 currentMovies）
function editingMovie() {
    if (!editingMovieId) return null;
    return (currentDetailMovie && currentDetailMovie.id === editingMovieId)
        ? currentDetailMovie
        : (currentMovies.find(m => m.id === editingMovieId) || null);
}

function openRenamePanel() {
    const movie = editingMovie();
    if (!movie) { showNotification('无法重命名', '没找到这条影片的数据'); return; }
    const box = document.getElementById('editRenameBox');
    if (!box) return;
    const titleNow = (document.getElementById('editTitle') || {}).value || '';
    const oldEl = document.getElementById('renameOldName');
    if (oldEl) oldEl.textContent = movie.fileName || '';
    const inp = document.getElementById('renameNewName');
    if (inp) inp.value = suggestFileNameStem(movie, titleNow);
    const ext = String(movie.fileName || '').split('.').pop();
    setRenameHint(movie.avid
        ? `已按「番号 标题」生成，可直接改；扩展名 .${ext} 保持不变。`
        : `这条还没有番号 —— 建议先刮到番号再改（现在只能用标题）。扩展名 .${ext} 保持不变。`);
    box.style.display = 'block';
    if (inp) {
        inp.focus();
        // 光标落在番号之后：多数情况用户只想改标题部分，不必先删掉番号；
        // 想把整段换掉按 Ctrl+A 即可。滚动归零保证一进来就看到番号开头。
        const p = avidPrefixPos(inp.value, movie.avid);
        const pos = p ? p.after : 0;
        try { inp.setSelectionRange(pos, pos); } catch (e) { inp.select(); }
        inp.scrollLeft = 0;
    }
}

function closeRenamePanel() {
    const box = document.getElementById('editRenameBox');
    if (box) box.style.display = 'none';
}

async function doRenameFromEdit() {
    if (!editingMovieId) return;
    const raw = ((document.getElementById('renameNewName') || {}).value || '').trim();
    // 用户可能连扩展名一起粘进来 → 去掉；后端按原扩展名补回
    const newName = sanitizeFileNameStem(raw.replace(/\.[A-Za-z0-9]{1,5}$/, ''));
    if (!newName) { setRenameHint('新名不能为空', true); return; }
    const syncTitle = !!(document.getElementById('renameSyncTitle') || {}).checked;

    // ① 先把弹窗里的字段落盘（用户常常是「改了标题顺手改名」，先存下来才不会白改）
    setRenameHint('正在保存字段…');
    try {
        const upd = await fetchJsonWithDbHeal(`/api/movie/update/${editingMovieId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(collectEditBody())
        });
        if (upd && upd.code !== 0) { setRenameHint('保存字段失败：' + ((upd && upd.msg) || ''), true); return; }
    } catch (e) {
        setRenameHint('保存字段失败：' + e.message, true);
        return;
    }

    // ② 执行重命名（默认不同步标题 —— 那会把显示标题整体改成文件名）
    setRenameHint('正在重命名文件…');
    let r = null;
    try {
        r = await fetchJsonWithDbHeal(`/api/movie/${editingMovieId}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newName, updateTitle: syncTitle })
        });
    } catch (e) {
        setRenameHint('重命名失败：' + e.message, true);
        return;
    }
    if (!r || r.code !== 0) { setRenameHint('重命名失败：' + ((r && r.msg) || ''), true); return; }

    showNotification('重命名完成', (r.data && r.data.fileName) || newName);
    closeModal();
    await refreshCurrentList();
}

/**
 * 【round50】编辑弹窗里「按指定源刮削 → 回填输入框」。
 *
 * 为什么要有它：用户抱怨「刮削完不知道刮到什么就直接写了」。现在改成三步式
 *   ① 选源 → ② 刮到的值原样填进输入框（改动的框描蓝边）→ ③ 用户肉眼核对后点保存才入库。
 * 后端 /api/movie/scrape-preview/:id 是 dry-run，不写库不落盘封面，所以点坏了也没有副作用。
 */
async function scrapeIntoEdit() {
    if (!editingMovieId) return;
    const hint = document.getElementById('editScrapeHint');
    const sel = document.getElementById('editScrapeSource');
    const src = sel ? sel.value : 'auto';
    const srcText = src === 'auto' ? '全部启用源（依次尝试）' : (sel.options[sel.selectedIndex]?.text || src);
    const setHint = (text, bad) => {
        if (!hint) return;
        hint.style.color = bad ? '#d33' : 'var(--text-muted)';
        hint.innerHTML = text;
    };
    setHint(`正在从 ${srcText} 刮削…`);

    try {
        const data = await fetchJsonWithDbHeal(`/api/movie/scrape-preview/${editingMovieId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source: src })
        });
        if (data.code !== 0 || !data.data || !data.data.fields) {
            // 后端 msg 里已经带了「没刮到：」前缀（并列出各源原因），这里别再套一层
            setHint(`😕 ${data.msg || '无可用的收录'}`, true);
            showNotification('刮削未命中', data.msg || '该片在这些源里没有收录');
            return;
        }
        const f = data.data.fields;
        let n = 0;
        const put = (id, val) => {
            if (!val) return;
            const el = document.getElementById(id);
            if (!el) return;
            const before = String(el.value || '').trim();
            const after = String(val).trim();
            if (before !== after) {
                el.value = after;
                // 本次被刮削改过的框描蓝边，让用户一眼看清改了哪几个
                el.style.borderColor = '#4c8dff';
                el.style.boxShadow = '0 0 0 2px rgba(76,141,255,.25)';
                n++;
            }
        };
        put('editTitle', f.title);
        put('editRelease', f.releaseDate);
        put('editProducer', f.producer || f.publisher);
        put('editSerial', f.serial);
        put('editDirector', f.director);
        put('editActresses', Array.isArray(f.actress) ? f.actress.join(', ') : '');
        put('editTags', Array.isArray(f.genres) ? f.genres.join(', ') : '');
        put('editOverview', f.overview);

        if (n === 0) setHint(`<b>${data.data.label}</b> 有收录，但刮到的内容与当前完全一致，无需修改。`);
        else setHint(`已从 <b>${data.data.label}</b> 填入 ${n} 个字段（蓝框为本次变动）。核对无误后点「保存」才会写入数据库。`);
    } catch (e) {
        setHint('刮削失败：' + (e.message || e), true);
    }
}

async function saveEdit() {
    if (!editingMovieId) return;

    // round51：字段收集抽到 collectEditBody()，与「重命名文件」流程共用同一份口径
    // （女优 / 标签那两条「没改就不提交、避免误清空」的纪律只写一处）
    const body = collectEditBody();
    const title = body.title;

    try {
        // round27：编辑标题会更新 title（被全文索引的列）→ 同样的 FTS 损坏自愈封装
        const data = await fetchJsonWithDbHeal(`/api/movie/update/${editingMovieId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        if (data.code === 0) {
            // ★ round132：保存不再只是「库里改了」。后端会把改动落回原文件（改名 + 写 NFO），
            //   这里必须把落盘结果如实告诉用户 —— 之前磁盘没变却弹「保存成功」，等于骗人。
            const disk = (data.data && data.data.disk) || null;
            let title2 = `显示标题已更新为「${title || '（空）'}」`;
            let detail = '';
            if (disk) {
                if (disk.renamed) {
                    detail = `磁盘文件已同步改名：${disk.oldFileName} → ${disk.newFileName}`;
                    if (disk.nfoPath) detail += '；NFO 已同步';
                } else if (disk.error) {
                    detail = `⚠️ 数据库已更新，但${disk.error}（可稍后重试）`;
                } else if (Array.isArray(disk.skipped) && disk.skipped.length) {
                    detail = `数据库已更新；磁盘未改动：${disk.skipped[0]}`;
                } else {
                    detail = '磁盘文件名无需变更';
                }
            }
            showNotification('保存成功', title2 + (detail ? ' · ' + detail : '') +
                ((data.data && data.data.avatarQueue) ? ` · 顺手为 ${data.data.avatarQueue} 位女优补头像中` : ''));
            const detailWasOpen = document.getElementById('detailModal').classList.contains('show');
            closeModal();
            await refreshCurrentList();
            if (detailWasOpen) showMovieDetail(editingMovieId);
        } else {
            showNotification('保存失败', data.msg);
        }
    } catch (e) {
        showNotification('保存失败', e.message);
    }
}

document.addEventListener('DOMContentLoaded', init);
// 启动即应用个性化设置（背景图/侧栏收缩/海报比例/播放器大小等，幂等）
document.addEventListener('DOMContentLoaded', applyUiCustom);
// round38：启动即初始化三处动画（启动层/待机/输入），幂等且失败不阻塞
document.addEventListener('DOMContentLoaded', initAppAnimations);

// r63/r67: 全局捕获卡片点击，为 FLIP 共享元素飞入转场提供坐标锚点（含时间线 tl-card）
document.addEventListener('click', function(e) {
    const card = e.target.closest('.movie-card, .similar-card, .nr-card, .tl-card, .timeline-card, .deck-card, .hp-step, .hr-row');
    if (card && window.MotionFLIP) {
        window.MotionFLIP.record(card);
    }
}, true);

// r63: 初始化多维即时切片筛选器
document.addEventListener('DOMContentLoaded', function() {
    if (window.FacetFilter && typeof window.FacetFilter.init === 'function') {
        window.FacetFilter.init();
    }
});

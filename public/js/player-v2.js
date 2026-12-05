// ================================================================
// player-v2.js —— 播放器 v2（v6.9.2 P1）
//   ① 自定义控制条（取代 <video controls>：播放/进度/音量/全屏）
//   ② 追番选集抽屉 + 换源（复用 #playerPlaylistDrawer）
//   ③ 浮窗模式（拖拽 / 缩放 / 记忆 / 双击标题栏切换）
//
// 依赖：
//   · app.js 提供 closePlayer / playPrevEpisode / togglePlayerPlaylistDrawer 等全局函数
//   · series-view.js 提供 SeriesView.getSeason / getSources / playIndex / changeSource
// 本模块只做 UI 与窗口行为，不碰播放地址/进度上报。
// ================================================================
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const LS_MODE = 'cv.player.mode';   // theater | float
    const LS_GEOM = 'cv.player.geom';   // { x, y, w, h }
    const FLOAT_MIN_W = 320;
    const FLOAT_MIN_H = 220;
    const DEFAULT_W = 560;
    const HEAD_FOOT_EST = 96;

    let els = null;
    let floatMode = false;
    let geom = null;
    let drag = null;          // { kind, sx, sy, ox, oy, w, h }
    let clickTimer = 0;
    let bound = false;

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    function loadJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            if (raw == null) return fallback;
            const v = JSON.parse(raw);
            return v == null ? fallback : v;
        } catch (e) { return fallback; }
    }
    function saveJson(key, v) {
        try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* 忽略 */ }
    }
    function isOpen() {
        return !!(els && els.modal && els.modal.classList.contains('show'));
    }
    function season() {
        return (window.SeriesView && typeof window.SeriesView.getSeason === 'function')
            ? window.SeriesView.getSeason() : null;
    }
    function fmt(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const ss = String(s % 60).padStart(2, '0');
        return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + ss;
    }

    // ----------------------------------------------------------------
    // 元素缓存与基础同步
    // ----------------------------------------------------------------
    function cache() {
        if (els) return els;
        els = {
            modal: $('playerModal'),
            win: $('playerWindow'),
            stage: $('playerStage'),
            head: $('playerHead'),
            video: $('videoPlayer'),
            playBtn: $('playerPlayBtn'),
            bigPlay: $('playerBigPlay'),
            buffering: $('playerBuffering'),
            errorBox: $('playerError'),
            errorTitle: $('playerErrorTitle'),
            errorMsg: $('playerErrorMsg'),
            errorRetry: $('playerErrorRetry'),
            errorSwitch: $('playerErrorSwitch'),
            muteBtn: $('playerMuteBtn'),
            vol: $('playerVolume'),
            fsBtn: $('playerFullscreenBtn'),
            floatBtn: $('playerFloatBtn'),
            detachBtn: $('playerDetachBtn'),
            epBtn: $('playerEpisodesBtn'),
            epBadge: $('playerEpBadge'),
            time: $('playerTime'),
            drawer: $('playerPlaylistDrawer'),
            drawerTitle: $('playerDrawerTitle'),
            sourceSel: $('playerSourceSelect'),
            list: $('playerPlaylistItems'),
            resize: $('playerResize'),
        };
        return els;
    }

    // ----------------------------------------------------------------
    // P2.2 缓冲指示器：延迟 300ms 才显示，避免瞬时卡顿闪一下
    // ----------------------------------------------------------------
    const BUFFER_DELAY_MS = 300;
    let bufferTimer = 0;

    function showBuffering() {
        clearTimeout(bufferTimer);
        bufferTimer = setTimeout(() => {
            const e = cache();
            if (e.buffering) e.buffering.classList.add('show');
        }, BUFFER_DELAY_MS);
    }
    function hideBuffering() {
        clearTimeout(bufferTimer);
        bufferTimer = 0;
        const e = cache();
        if (e.buffering) e.buffering.classList.remove('show');
    }

    /** 播放失败面板：只给人性化文案，不暴露引擎错误码 */
    function showError(title, msg) {
        const e = cache();
        if (!e.errorBox) return;
        if (e.errorTitle) e.errorTitle.textContent = String(title || '这个源暂时连不上');
        if (e.errorMsg) e.errorMsg.textContent = String(msg || '可能是源站临时维护或被限流');
        e.errorBox.hidden = false;
        hideBuffering();
    }
    function hideError() {
        const e = cache();
        if (e.errorBox) e.errorBox.hidden = true;
    }

    // ----------------------------------------------------------------
    // P2.3 控制栏自动渐隐 + 字幕避让（mpv dynamic_margins 思路）
    // ----------------------------------------------------------------
    const CONTROLS_HIDE_MS = 3000;
    let controlsTimer = 0;

    function revealControls() {
        const e = cache();
        if (!e.modal) return;
        e.modal.classList.remove('controls-hidden');
        e.modal.classList.add('controls-visible');
        clearTimeout(controlsTimer);
        const v = e.video;
        /* 暂停/未起播时保持可见（用户要看控制条）；播放中才 3s 后隐藏 */
        if (v && !v.paused && v.readyState >= 2) {
            controlsTimer = setTimeout(hideControls, CONTROLS_HIDE_MS);
        }
    }
    function hideControls() {
        const e = cache();
        if (!e.modal) return;
        clearTimeout(controlsTimer);
        const v = e.video;
        if (v && v.paused) return;            // 暂停态不隐藏
        e.modal.classList.add('controls-hidden');
        e.modal.classList.remove('controls-visible');
    }
    function resetControls() {
        clearTimeout(controlsTimer);
        const e = cache();
        if (e.modal) {
            e.modal.classList.remove('controls-hidden');
            e.modal.classList.remove('controls-visible');
        }
    }

    function syncPlay() {
        const v = cache().video;
        if (!v) return;
        const paused = v.paused;
        if (els.playBtn) {
            els.playBtn.textContent = paused ? '▶' : '❚❚';
            els.playBtn.setAttribute('aria-label', paused ? '播放' : '暂停');
        }
        if (els.bigPlay) els.bigPlay.classList.toggle('show', paused);
    }
    function syncVolume() {
        const v = els.video;
        if (!v) return;
        const muted = v.muted || v.volume === 0;
        if (els.muteBtn) {
            els.muteBtn.textContent = muted ? '🔇' : (v.volume > 0.5 ? '🔊' : '🔉');
            els.muteBtn.setAttribute('aria-label', muted ? '取消静音' : '静音');
        }
        if (els.vol) els.vol.value = String(muted ? 0 : v.volume);
    }
    function syncTime() {
        const v = els.video;
        if (!v || !els.time) return;
        els.time.textContent = fmt(v.currentTime) + ' / ' + fmt(v.duration);
    }

    // ----------------------------------------------------------------
    // 播放 / 全屏
    // ----------------------------------------------------------------
    function togglePlay() {
        const v = els.video;
        if (!v) return;
        if (v.paused) {
            try {
                const p = v.play();
                if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch (e) { /* 老内核 play() 可能不同步返回 Promise */ }
        } else {
            v.pause();
        }
    }
    function toggleFullscreen() {
        // 全屏整个播放器窗口（而不是 stage）：自定义控制条要留在画面里
        const target = els.win || els.stage;
        if (!target) return;
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else target.requestFullscreen().catch(() => {});
    }

    /* v6.9.5：真正脱离应用窗口的播放器。
     * Electron 端在 main.js 里给 /player-window.html 开了独立 BrowserWindow；
     * 普通浏览器里 window.open 也会得到一个可拖到应用外的系统窗口。
     * 主播放器随即关闭，进度由独立窗口自己写回。 */
    function detachPlayer() {
        const s = window.__cvStream;
        if (!s || !s.url) {
            if (typeof window.showNotification === 'function') {
                window.showNotification('无法独立播放', '当前播放源没有可传递的地址');
            }
            return false;
        }
        const video = els.video;
        const titleEl = document.getElementById('playerTitle');
        const data = {
            url: s.url,
            kind: s.kind || 'file',
            title: titleEl ? titleEl.textContent : '播放',
            episodeId: Number(window.__cvPlayingEpisode) || 0,
            movieId: Number(s.movieId) || 0,
            startAt: video ? video.currentTime : 0,
        };
        const key = 'cv:detached:' + Date.now() + ':' + Math.random().toString(36).slice(2, 8);
        try { localStorage.setItem(key, JSON.stringify(data)); } catch (e) { /* 忽略 */ }
        const w = window.open('/player-window.html?k=' + encodeURIComponent(key), 'cvDetachedPlayer',
            'popup=yes,width=760,height=470,resizable=yes');
        if (!w) {
            try { localStorage.removeItem(key); } catch (e) { /* 忽略 */ }
            if (typeof window.showNotification === 'function') {
                window.showNotification('弹窗被拦截', '请允许本站弹窗后重试');
            }
            return false;
        }
        try { w.focus(); } catch (e) { /* 忽略 */ }
        if (typeof window.closePlayer === 'function') window.closePlayer();
        return true;
    }

    // ----------------------------------------------------------------
    // 浮窗：几何 / 拖拽 / 缩放
    // ----------------------------------------------------------------
    function defaultGeom() {
        const w = Math.min(DEFAULT_W, Math.max(FLOAT_MIN_W, window.innerWidth - 48));
        const h = Math.min(
            Math.round(w * 9 / 16) + HEAD_FOOT_EST,
            Math.max(FLOAT_MIN_H, window.innerHeight - 48)
        );
        return { x: Math.max(12, window.innerWidth - w - 24), y: Math.max(12, window.innerHeight - h - 40), w, h };
    }
    function clampGeom(g) {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = Math.min(Math.max(FLOAT_MIN_W, Number(g.w) || DEFAULT_W), Math.max(FLOAT_MIN_W, vw - 8));
        const h = Math.min(Math.max(FLOAT_MIN_H, Number(g.h) || (DEFAULT_W * 9 / 16 + HEAD_FOOT_EST)), Math.max(FLOAT_MIN_H, vh - 8));
        const x = Math.min(Math.max(4, Number(g.x) || 0), Math.max(4, vw - w - 4));
        const y = Math.min(Math.max(4, Number(g.y) || 0), Math.max(4, vh - h - 4));
        return { x, y, w, h };
    }
    function applyGeom(g) {
        const win = els.win;
        if (!win) return;
        win.style.setProperty('--pw-x', g.x + 'px');
        win.style.setProperty('--pw-y', g.y + 'px');
        win.style.setProperty('--pw-w', g.w + 'px');
        win.style.setProperty('--pw-h', g.h + 'px');
    }
    function saveGeom() {
        if (geom) saveJson(LS_GEOM, geom);
    }

    function setFloat(on, persist) {
        const { modal, resize, floatBtn } = cache();
        if (!modal) return;
        if (on && window.innerWidth < 720) {
            if (typeof window.showNotification === 'function') {
                window.showNotification('浮窗不可用', '屏幕太窄，建议直接用全屏观看');
            }
            return;
        }
        floatMode = !!on;
        modal.classList.toggle('is-float', floatMode);
        document.body.classList.toggle('player-float', floatMode);
        if (resize) resize.hidden = !floatMode;
        if (floatBtn) {
            floatBtn.textContent = floatMode ? '⛶' : '⇱';
            floatBtn.title = floatMode ? '回到剧场（双击标题栏也可切换）' : '浮窗播放（应用可继续操作）';
        }
        if (floatMode) {
            geom = clampGeom(loadJson(LS_GEOM, null) || geom || defaultGeom());
            applyGeom(geom);
        } else {
            saveGeom();
        }
        if (persist) saveJson(LS_MODE, floatMode ? 'float' : 'theater');
    }

    function startDrag(e) {
        if (e.button !== 0) return;
        if (e.target.closest('button, select, input, .close-btn, .ph-btn')) return;
        /* v6.9.8：剧场模式下也能拖 —— 一拖就自动转浮窗。
           以前只有 is-float 才允许拖，用户在全屏剧场里按住标题栏毫无反应，
           体感就是「连拖都拖不动」。 */
        if (!floatMode) {
            setFloat(true, true);
            /* setFloat 是同步写 CSS 变量的；getBoundingClientRect 会强制同步布局，
               所以这里能立刻量到浮窗的真实矩形，不需要等下一帧
               （等下一帧反而会错过 pointerdown 的指针捕获窗口）。 */
            beginDragFromCurrent(e);
            return;
        }
        beginDragFromCurrent(e);
    }

    function beginDragFromCurrent(e) {
        const r = els.win.getBoundingClientRect();
        drag = { kind: 'move', sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height };
        els.modal.classList.add('is-dragging');
        try { els.head.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
        e.preventDefault();
    }
    function startResize(e) {
        if (!floatMode || e.button !== 0) return;
        const r = els.win.getBoundingClientRect();
        drag = { kind: 'resize', sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height };
        els.modal.classList.add('is-resizing');
        try { els.resize.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
        e.preventDefault();
        e.stopPropagation();
    }
    function onPointerMove(e) {
        if (!drag) return;
        if (drag.kind === 'move') {
            /* v6.9.8：不再夹在应用窗口内。
               旧实现把 x/y 硬夹在 [4, vw-w-4]，于是「拖出窗口」永远做不到 ——
               用户拖到边缘就卡住。现在允许拖到负坐标/超出边界，
               只保证标题栏仍有一块留在可视区（否则就抓不回来了）。 */
            const grabW = Math.min(160, drag.w);
            const x = Math.min(Math.max(-drag.w + grabW, drag.ox + e.clientX - drag.sx), window.innerWidth - grabW);
            const y = Math.min(Math.max(0, drag.oy + e.clientY - drag.sy), window.innerHeight - 34);
            geom = { x, y, w: drag.w, h: drag.h };
        } else {
            const w = Math.min(Math.max(FLOAT_MIN_W, drag.w + e.clientX - drag.sx), Math.max(FLOAT_MIN_W, window.innerWidth - drag.ox - 4));
            const h = Math.min(Math.max(FLOAT_MIN_H, drag.h + e.clientY - drag.sy), Math.max(FLOAT_MIN_H, window.innerHeight - drag.oy - 4));
            geom = { x: drag.ox, y: drag.oy, w, h };
        }
        applyGeom(geom);
    }
    function endDrag() {
        if (!drag) return;
        const wasMove = drag.kind === 'move';
        drag = null;
        els.modal.classList.remove('is-dragging', 'is-resizing');
        saveGeom();
        /* v6.9.8：松手时如果浮窗已经有相当一部分在应用窗口外，
           说明用户是想把它拖出去 → 转成真正的独立窗口（可以移到副屏/盖住别的应用）。
           阈值取 40px：手抖拖到边缘一点点不算「拖出去」。 */
        if (wasMove && geom && floatMode) {
            const outLeft = -geom.x;
            const outRight = geom.x + geom.w - window.innerWidth;
            const outTop = -geom.y;
            const outBottom = geom.y + geom.h - window.innerHeight;
            const farOut = Math.max(outLeft, outRight, outTop, outBottom) > 40;
            if (farOut) {
                if (typeof window.showNotification === 'function') {
                    window.showNotification('已拖出应用窗口', '转为独立窗口播放，可移动到任意位置或副屏');
                }
                if (!detachPlayer()) {
                    /* 没有可传递的播放地址 → 退回窗口内，别让浮窗卡在屏幕外抓不回来 */
                    geom = clampGeom(geom);
                    applyGeom(geom);
                    saveGeom();
                }
            }
        }
    }

    // ----------------------------------------------------------------
    // 音量：0–200%，>100% 用 Web Audio 增益（带限幅防削波）
    // ----------------------------------------------------------------
    /* 为什么需要这个：`video.volume` 上限是 1.0，很多片源本身录得偏小
       （实测同一文件 PotPlayer 明显更响，因为它有音量放大/标准化）。
       这里把 video 接到 GainNode，滑块超过 100% 时用 >1 的增益补足响度；
       为了不削波，串一个阈值 −1dB、比率 20:1 的压缩器 —— 正常音量下几乎不介入，
       只有接近满刻度时才压住峰值。

       注意：createMediaElementSource 对同一个 video 元素只能调用一次，
       重复调用会抛 InvalidStateError，所以必须缓存，且失败时退回原生 volume。 */
    let audioCtx = null;
    let gainNode = null;
    let srcNode = null;
    let compNode = null;
    let audioWired = false;
    let resumeHooked = false;

    /* AudioContext 在没有用户手势时是 suspended 的（浏览器策略），
       这时增益链不出声。挂一个一次性监听：用户第一次点/按键就 resume。 */
    function hookAudioResume() {
        if (resumeHooked) return;
        resumeHooked = true;
        const kick = () => {
            if (audioCtx && audioCtx.state === 'suspended') {
                audioCtx.resume().catch(() => { /* 下次交互再试 */ });
            }
        };
        ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => {
            document.addEventListener(ev, kick, { passive: true });
        });
    }

    function ensureAudioChain() {
        if (audioWired) return true;
        const video = els && els.video;
        if (!video) return false;
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return false;
            audioCtx = new AC();
            srcNode = audioCtx.createMediaElementSource(video);
            gainNode = audioCtx.createGain();
            compNode = audioCtx.createDynamicsCompressor();
            compNode.threshold.value = -1;
            compNode.knee.value = 6;
            compNode.ratio.value = 20;
            compNode.attack.value = 0.002;
            compNode.release.value = 0.18;
            srcNode.connect(gainNode);
            gainNode.connect(compNode);
            compNode.connect(audioCtx.destination);
            audioWired = true;
            hookAudioResume();
            if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
            return true;
        } catch (e) {
            /* 跨源视频（没给 CORS 头）会 taint，MediaElementSource 出来是静音。
               这种时候宁可不要增益，也不能让用户没声音。 */
            audioWired = false;
            audioCtx = null; gainNode = null; srcNode = null; compNode = null;
            return false;
        }
    }

    /**
     * @param {number} v  0..2（1 = 原始音量）
     * @param {boolean} silentInit 初始化时不提示
     */
    function setVolume(v, silentInit) {
        const video = els && els.video;
        const pctEl = document.getElementById('playerVolumePct');
        const pct = Math.round(Math.max(0, Math.min(2, Number(v) || 0)) * 100);
        if (pctEl) pctEl.textContent = pct + '%';
        if (!video) return;

        if (pct <= 100) {
            /* ≤100%：走原生音量，不接 Web Audio —— 避免多一次重采样 */
            if (audioWired && gainNode) gainNode.gain.value = 1;
            video.volume = pct / 100;
            return;
        }

        /* >100%：需要增益 */
        const ok = ensureAudioChain();
        if (!ok) {
            /* 接不上（不支持/跨源）→ 退回原生 100%，并提示一次 */
            video.volume = 1;
            if (!silentInit && typeof window.showNotification === 'function') {
                window.showNotification('音量增强不可用', '当前片源不支持增益，已使用原始音量');
            }
            return;
        }
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => { /* 等用户手势 */ });
        }
        video.volume = 1;                    // 源信号拉满，音量交给增益
        gainNode.gain.value = pct / 100;     // 1.0–2.0
    }

    // ----------------------------------------------------------------
    // 选集抽屉（追番在线季）
    // ----------------------------------------------------------------
    function renderQueueDrawer() {
        const s = season();
        const list = els.list;
        if (!s || !list || !Array.isArray(s.episodes)) return false;

        const eps = s.episodes;
        const cur = Number(s.current);
        if (els.drawerTitle) {
            els.drawerTitle.textContent = '☰ ' + (s.title || '选集') + (s.sourceName ? ' · ' + s.sourceName : '');
        }

        // 换源下拉（只有存在多个源时才有意义）
        const sources = (window.SeriesView && window.SeriesView.getSources && window.SeriesView.getSources()) || [];
        if (els.sourceSel) {
            if (sources.length > 1) {
                els.sourceSel.hidden = false;
                els.sourceSel.innerHTML = sources.map((src) => (
                    '<option value="' + esc(src.sourceId) + '"' + (src.sourceId === s.sourceId ? ' selected' : '') + '>'
                    + esc(src.sourceName) + '</option>'
                )).join('');
            } else {
                els.sourceSel.hidden = true;
            }
        }

        list.className = 'ppd-list ped-grid';
        list.innerHTML = eps.map((ep, i) => {
            const p = (s.progress || {})[ep.episodeNo] || {};
            const cls = (i === cur ? ' current' : '') + (p.watched && i !== cur ? ' watched' : '') + (p.position > 3 && i !== cur ? ' partial' : '');
            return '<button type="button" class="ped-ep' + cls + '" data-ped-idx="' + i + '" title="'
                + esc(ep.title || ('第' + ep.episodeNo + '集')) + '">' + esc(ep.episodeNo) + '</button>';
        }).join('');
        list.querySelectorAll('[data-ped-idx]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.getAttribute('data-ped-idx'));
                closeDrawer();
                if (window.SeriesView && window.SeriesView.playIndex) window.SeriesView.playIndex(idx);
            });
        });

        if (els.epBadge) {
            els.epBadge.hidden = !(cur >= 0 && eps[cur]);
            els.epBadge.textContent = (cur >= 0 && eps[cur]) ? '第 ' + eps[cur].episodeNo + ' 集' : '';
        }
        const badge = $('playerQueueBadge');
        if (badge) badge.textContent = (cur >= 0 ? cur + 1 : 1) + '/' + eps.length;
        if (els.epBtn) els.epBtn.hidden = false;
        return true;
    }

    function closeDrawer() {
        if (els.drawer) els.drawer.style.display = 'none';
        const hover = $('playerHoverPreview');
        if (hover) hover.style.display = 'none';
    }
    function openDrawer() {
        if (!els.drawer) return;
        if (!renderQueueDrawer()) {
            // 不是追番在线季：交给原播放队列逻辑
            if (typeof window.togglePlayerPlaylistDrawer === 'function' && els.drawer.style.display === 'none') {
                window.togglePlayerPlaylistDrawer();
            }
            return;
        }
        els.drawer.style.display = 'flex';
    }
    function openEpisodes() {
        const e = cache();
        if (!e || !e.drawer) return;
        if (!season()) {
            if (typeof window.showNotification === 'function') window.showNotification('没有选集', '当前播放的不是追番在线剧集');
            return;
        }
        // E / 选集按钮都是开合
        if (e.drawer.style.display !== 'none') { closeDrawer(); return; }
        openDrawer();
    }

    // ----------------------------------------------------------------
    // 生命周期
    // ----------------------------------------------------------------
    function onOpen() {
        cache();
        if (!els || !els.video) return;
        /* P2.2/P2.3：新片开始，清掉上一片的缓冲圈/失败面板/渐隐状态 */
        hideBuffering();
        hideError();
        resetControls();
        syncPlay();
        syncVolume();
        syncTime();
        const s = season();
        if (els.epBtn) els.epBtn.hidden = !s;
        if (els.epBadge) {
            const cur = s ? Number(s.current) : -1;
            const curEp = (s && cur >= 0) ? (s.episodes || [])[cur] : null;
            els.epBadge.hidden = !curEp;
            els.epBadge.textContent = curEp ? '第 ' + curEp.episodeNo + ' 集' : '';
        }
        if (!s && els.sourceSel) els.sourceSel.hidden = true;

        // 小屏不做浮窗（没有拖动空间），强制剧场
        const savedMode = loadJson(LS_MODE, 'theater');
        const wantFloat = savedMode === 'float' && window.innerWidth >= 720;
        setFloat(wantFloat, false);

        // 让队列/选集抽屉跟着新一集刷新（app.js 里会优先走本模块的 renderQueueDrawer）
        try { window.updatePlayerQueueUI(); } catch (e) { /* 忽略 */ }
        // 新片开始，抽屉先收起
        closeDrawer();
        /* v6.9.2 P2：画质增强跟随播放器生命周期（换集会重建纹理） */
        if (window.PlayerSR && window.PlayerSR.onOpen) window.PlayerSR.onOpen();
    }

    function onClose() {
        if (floatMode) saveGeom();
        document.body.classList.remove('player-float');
        clearTimeout(clickTimer);
        clickTimer = 0;
        /* P2.2/P2.3：关闭时清干净，否则定时器会带着状态进下一部片 */
        hideBuffering();
        hideError();
        resetControls();
        if (window.PlayerSR && window.PlayerSR.onClose) window.PlayerSR.onClose();
    }

    // ----------------------------------------------------------------
    // 绑定
    // ----------------------------------------------------------------
    function bind() {
        if (bound) return;
        cache();
        if (!els || !els.modal) return;
        bound = true;

        const { video, modal, stage, head, resize, playBtn, bigPlay, muteBtn, vol, fsBtn, floatBtn, detachBtn, epBtn } = els;

        playBtn && playBtn.addEventListener('click', togglePlay);
        bigPlay && bigPlay.addEventListener('click', togglePlay);
        fsBtn && fsBtn.addEventListener('click', toggleFullscreen);
        floatBtn && floatBtn.addEventListener('click', (e) => { e.stopPropagation(); setFloat(!floatMode, true); });
        detachBtn && detachBtn.addEventListener('click', (e) => { e.stopPropagation(); detachPlayer(); });
        epBtn && epBtn.addEventListener('click', (e) => { e.stopPropagation(); openEpisodes(); });

        // 独立播放器关闭后：刷新追番历史（进度由独立窗口自己写回）
        window.addEventListener('message', (e) => {
            if (e.origin !== location.origin) return;
            if (!e.data || e.data.type !== 'cv-detached-closed') return;
            document.dispatchEvent(new CustomEvent('cv:player-closed'));
            if (typeof window.showNotification === 'function' && e.data.saved) {
                window.showNotification('独立播放已结束', '进度已保存，可回到追番页继续');
            }
        });

        muteBtn && muteBtn.addEventListener('click', () => {
            if (!video) return;
            video.muted = !video.muted;
        });
        vol && vol.addEventListener('input', () => {
            if (!video) return;
            video.muted = false;
            setVolume(Number(vol.value) || 0);
        });
        /* 初始化一次：把已保存的音量应用回去（含 >100% 的增益） */
        setVolume(Number(vol && vol.value) || 1, true);

        // 点击视频：暂停/播放；双击：全屏。单击延迟 200ms 让位于双击。
        stage && stage.addEventListener('click', (e) => {
            if (e.target.closest('button, input, select, .player-submenu, .player-playlist-drawer')) return;
            clearTimeout(clickTimer);
            clickTimer = setTimeout(togglePlay, 200);
        });
        stage && stage.addEventListener('dblclick', (e) => {
            if (e.target.closest('button, input, select, .player-submenu, .player-playlist-drawer')) return;
            clearTimeout(clickTimer);
            toggleFullscreen();
        });

        // 浮窗拖拽 / 缩放
        head && head.addEventListener('pointerdown', startDrag);
        head && head.addEventListener('dblclick', (e) => {
            if (e.target.closest('button, .ph-btn, .close-btn')) return;
            setFloat(!floatMode, true);
        });
        resize && resize.addEventListener('pointerdown', startResize);
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);

        window.addEventListener('resize', () => {
            if (!floatMode || !geom) return;
            geom = clampGeom(geom);
            applyGeom(geom);
        });

        // 媒体事件 → 控件状态
        if (video) {
            video.addEventListener('play', syncPlay);
            video.addEventListener('pause', syncPlay);
            video.addEventListener('volumechange', syncVolume);
            video.addEventListener('loadedmetadata', () => { syncTime(); syncPlay(); });
            video.addEventListener('timeupdate', syncTime);

            /* P2.2：缓冲指示器（延迟 300ms，瞬时卡顿不闪） */
            video.addEventListener('waiting', showBuffering);
            video.addEventListener('playing', hideBuffering);
            video.addEventListener('canplay', hideBuffering);
            video.addEventListener('seeking', showBuffering);
            video.addEventListener('seeked', hideBuffering);
            video.addEventListener('error', hideBuffering);

            /* P2.3：控制栏渐隐 —— 播放时 3s 无操作隐藏，任何交互立即唤出 */
            video.addEventListener('play', revealControls);
            video.addEventListener('pause', revealControls);
            video.addEventListener('playing', revealControls);
        }

        /* 鼠标移动/键盘操作都算「有操作」，重新计时 */
        const wake = () => { if (isOpen()) revealControls(); };
        modal && modal.addEventListener('pointermove', wake);
        modal && modal.addEventListener('pointerdown', wake);
        modal && modal.addEventListener('keydown', wake, true);
        modal && modal.addEventListener('pointerleave', () => {
            const v = cache().video;
            if (v && !v.paused) hideControls();
        });

        /* P2.2：失败面板的两个按钮 */
        if (els.errorRetry) {
            els.errorRetry.addEventListener('click', (e) => {
                e.stopPropagation();
                hideError();
                const v = cache().video;
                if (!v) return;
                const t = v.currentTime;
                /* 重新加载当前地址并回到原进度 */
                const src = v.currentSrc || window.__cvStream && window.__cvStream.url;
                if (src) {
                    v.src = src;
                    v.addEventListener('loadedmetadata', () => { try { v.currentTime = t; } catch (err) { /* */ } }, { once: true });
                    v.play().catch(() => {});
                }
            });
        }
        if (els.errorSwitch) {
            els.errorSwitch.addEventListener('click', (e) => {
                e.stopPropagation();
                hideError();
                /* 交给在线播放链路换源（追番 SeriesView / 番剧解析 MediaSource） */
                const sv = window.__svSeason;
                if (sv && window.SeriesView && typeof window.SeriesView.onPlaybackFatal === 'function') {
                    window.SeriesView.onPlaybackFatal('network');
                } else if (window.currentOnlinePlayback && window.MediaSource
                    && typeof window.MediaSource.onPlaybackFatal === 'function') {
                    window.MediaSource.onPlaybackFatal('network');
                } else if (typeof window.showNotification === 'function') {
                    window.showNotification('无法自动换源', '这是本地文件或没有备用源，请手动选择', 'info');
                }
            });
        }

        // 抽屉换源：始终按“当前这一集”换，保持观看位置
        els.sourceSel && els.sourceSel.addEventListener('change', () => {
            const s = season();
            if (!s || !window.SeriesView || !window.SeriesView.changeSource) return;
            const cur = Number(s.current);
            const epNo = (s.episodes[cur] || {}).episodeNo;
            window.SeriesView.changeSource(els.sourceSel.value, epNo);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { bind(); });
    } else {
        bind();
    }

    window.PlayerV2 = {
        onOpen,
        onClose,
        openEpisodes,
        renderQueueDrawer,
        closeDrawer,
        setFloat: (on) => setFloat(!!on, true),
        isFloat: () => floatMode,
        /* P2.2：供 app.js 的 hls fatal 处理在重试耗尽后弹失败面板 */
        showError,
        hideError,
        /* P2.3：控制栏渐隐的外部入口（切集/换源后重新计时） */
        revealControls,
        resetControls,
    };
})();

// ================================================================
// player-window.js —— 独立播放器窗口（v6.9.5）
//   由 player-v2.js 的「⧉ 独立窗口」打开，地址 /player-window.html?k=<localStorage key>。
//   数据经 localStorage 传递（同源），播放进度写回 /api/series/episode/progress。
//   窗口是 Electron 无边框 BrowserWindow：自绘标题栏拖动，右下角缩放由系统处理。
// ================================================================
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const LS_PREFIX = 'cv:detached:';

    let data = null;
    let hls = null;
    let lastSave = 0;
    let savedOnce = false;

    function readPayload() {
        const q = new URLSearchParams(location.search);
        const key = q.get('k') || '';
        if (!key.startsWith(LS_PREFIX)) return null;
        let raw = null;
        try { raw = localStorage.getItem(key); } catch (e) { return null; }
        try { localStorage.removeItem(key); } catch (e) { /* 忽略 */ }
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (e) { return null; }
    }

    function showMsg(text) {
        const box = $('dwMsg');
        if (!box) return;
        box.textContent = text;
        box.hidden = false;
    }

    function saveProgress(done) {
        if (!data || !data.episodeId) return;
        const v = $('dwVideo');
        if (!v || !isFinite(v.duration) || v.duration <= 0) return;
        const now = Date.now();
        if (!done && now - lastSave < 10000) return;
        lastSave = now;
        savedOnce = true;
        const body = {
            episodeId: data.episodeId,
            position: Math.floor(v.currentTime),
            duration: Math.floor(v.duration),
        };
        if (done) body.watched = 1;
        fetch('/api/series/episode/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }).catch(() => {});
    }

    function loadHls() {
        return new Promise((resolve, reject) => {
            if (window.Hls) { resolve(window.Hls); return; }
            const s = document.createElement('script');
            s.src = 'lib/hls.min.js';
            s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js 未就绪')));
            s.onerror = () => reject(new Error('hls.js 加载失败'));
            document.head.appendChild(s);
        });
    }

    function notifyOpener() {
        try {
            if (window.opener && !window.opener.closed) {
                window.opener.postMessage({ type: 'cv-detached-closed', saved: savedOnce }, location.origin);
            }
        } catch (e) { /* 忽略 */ }
    }

    function closeSelf() {
        saveProgress(false);
        notifyOpener();
        try { window.close(); } catch (e) { /* 忽略 */ }
    }

    function boot() {
        data = readPayload();
        const v = $('dwVideo');
        if (!data || !data.url) {
            showMsg('没有拿到播放地址。请回到应用里重新点「⧉ 独立窗口」。');
            return;
        }
        $('dwTitle').textContent = data.title || '播放';
        if (data.episodeId) $('dwEp').textContent = '第 ' + (data.episodeId) + ' 集';

        const isHls = data.kind === 'hls' || /\.m3u8(\?|$)/.test(data.url);
        if (isHls) {
            loadHls().then((Hls) => {
                if (Hls.isSupported()) {
                    hls = new Hls({ maxBufferLength: 30 });
                    hls.on(Hls.Events.ERROR, (_e, d) => {
                        if (!d || !d.fatal) return;
                        if (d.type === Hls.ErrorTypes.NETWORK_ERROR) {
                            showMsg('这个源连接失败，正在重试…');
                            try { hls.startLoad(); } catch (e) { /* 忽略 */ }
                        } else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) {
                            showMsg('解码失败，正在恢复…');
                            try { hls.recoverMediaError(); } catch (e) { /* 忽略 */ }
                        } else {
                            showMsg('该源无法播放，请回应用换一个来源。');
                        }
                    });
                    hls.loadSource(data.url);
                    hls.attachMedia(v);
                } else {
                    v.src = data.url;
                }
            }).catch(() => { v.src = data.url; });
        } else {
            v.src = data.url;
        }

        if (data.startAt > 1) {
            v.addEventListener('loadedmetadata', () => {
                try { v.currentTime = data.startAt; } catch (e) { /* 忽略 */ }
            }, { once: true });
        }
        const p = v.play();
        if (p && p.catch) p.catch(() => { /* 等用户点播放 */ });

        v.addEventListener('timeupdate', () => saveProgress(false));
        v.addEventListener('ended', () => saveProgress(true));
        v.addEventListener('error', () => {
            if (!isHls) showMsg('播放失败：文件或链接不可用。');
        });

        $('dwClose') && $('dwClose').addEventListener('click', closeSelf);
        $('dwBack') && $('dwBack').addEventListener('click', () => {
            saveProgress(false);
            notifyOpener();
            try { window.close(); } catch (e) { /* 忽略 */ }
        });
        window.addEventListener('beforeunload', () => saveProgress(false));
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); closeSelf(); }
            else if (e.key === ' ') {
                e.preventDefault();
                if (v.paused) { const r = v.play(); if (r && r.catch) r.catch(() => {}); } else v.pause();
            } else if (e.key === 'ArrowLeft') { e.preventDefault(); v.currentTime = Math.max(0, v.currentTime - 5); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); v.currentTime = Math.min(v.duration || 0, v.currentTime + 5); }
            else if (e.key === 'f' || e.key === 'F') {
                e.preventDefault();
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                else document.documentElement.requestFullscreen().catch(() => {});
            }
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();

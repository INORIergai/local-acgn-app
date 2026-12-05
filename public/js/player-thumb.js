/* ============================================================
   CinemaVault · player-thumb.js —— 进度条 hover 缩略图（P2）
   ------------------------------------------------------------
   后端：
     GET  /api/player/thumb-sprite?path=<视频路径>  → { ready, key, cues[], w, h }
     GET  /api/player/thumb-sprite.jpg?key=<hash>   → sprite 长图

   交互：
     · hover 进度条 → 按时间二分找 cue → 用 background-position 切出对应格
     · 缩略图下方显示时间码
     · 未生成时：接口返回 ready:false 并顺手触发生成，这里轮询几次；
       超时仍未好就静默不显示（不挡播放、不弹错）
   ============================================================ */
(function () {
    'use strict';

    const POLL_MAX = 8;          // 未就绪时最多轮询几次
    const POLL_MS = 1500;
    const DISPLAY_W = 160;       // 显示尺寸（与后端 THUMB_W 一致，避免再缩放糊掉）
    const DISPLAY_H = 90;

    let info = null;             // { key, cues, w, h }
    let box = null;
    let label = null;
    let pollLeft = 0;
    let pollTimer = 0;
    let bound = false;

    function ensureDom() {
        const bar = document.getElementById('playerProgress');
        if (!bar) return false;
        if (box) return true;
        const host = bar.closest('.player-ctrl-main') || bar.parentElement;
        if (!host) return false;
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

        box = document.createElement('div');
        box.className = 'cv-thumb-box';
        box.hidden = true;
        box.setAttribute('aria-hidden', 'true');

        const img = document.createElement('div');
        img.className = 'cv-thumb-img';
        label = document.createElement('div');
        label.className = 'cv-thumb-time';

        box.appendChild(img);
        box.appendChild(label);
        host.appendChild(box);
        return true;
    }

    /** 二分找 t 所在 cue */
    function cueAt(t) {
        const cues = info && info.cues;
        if (!cues || !cues.length) return null;
        let lo = 0, hi = cues.length - 1, ans = cues[0];
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (cues[mid].start <= t) { ans = cues[mid]; lo = mid + 1; }
            else { hi = mid - 1; }
        }
        return ans;
    }

    function fmtTime(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const p = (n) => String(n).padStart(2, '0');
        return (h ? p(h) + ':' : '') + p(m) + ':' + p(r);
    }

    function showAt(clientX) {
        const bar = document.getElementById('playerProgress');
        const video = document.getElementById('videoPlayer');
        if (!bar || !video || !info) return;
        const dur = Number(video.duration);
        if (!Number.isFinite(dur) || dur <= 0) return;
        const rect = bar.getBoundingClientRect();
        if (!rect.width) return;
        const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        const t = ratio * dur;
        const cue = cueAt(t);
        if (!cue) return;

        const img = box.querySelector('.cv-thumb-img');
        // 缩放比：sprite 单格 w×h，显示固定 DISPLAY_W×DISPLAY_H
        const k = DISPLAY_W / (info.w || DISPLAY_W);
        img.style.backgroundImage = 'url("/api/player/thumb-sprite.jpg?key=' + encodeURIComponent(info.key) + '")';
        img.style.backgroundSize = (info.cols * DISPLAY_W) + 'px auto';
        img.style.backgroundPosition = '-' + Math.round(cue.x * k) + 'px -' + Math.round(cue.y * k) + 'px';
        label.textContent = fmtTime(t);

        // 水平居中于鼠标，但不出容器左右边界
        const hostRect = box.parentElement.getBoundingClientRect();
        let left = clientX - hostRect.left - DISPLAY_W / 2;
        left = Math.max(4, Math.min(hostRect.width - DISPLAY_W - 4, left));
        box.style.left = Math.round(left) + 'px';
        box.hidden = false;
    }

    function hide() { if (box) box.hidden = true; }

    function bind() {
        if (bound) return;
        const bar = document.getElementById('playerProgress');
        if (!bar) return;
        bound = true;
        bar.addEventListener('mousemove', (e) => showAt(e.clientX));
        bar.addEventListener('mouseenter', (e) => showAt(e.clientX));
        bar.addEventListener('mouseleave', hide);
    }

    /** 载入某视频的 sprite；videoPath 为空（在线流）直接返回 */
    function load(videoPath) {
        info = null;
        hide();
        clearTimeout(pollTimer);
        if (!videoPath) return;          // 在线流没有可寻址路径，不支持
        if (!ensureDom()) return;
        bind();
        fetchInfo(videoPath, POLL_MAX);
    }

    function fetchInfo(videoPath, left) {
        fetch('/api/player/thumb-sprite?path=' + encodeURIComponent(videoPath))
            .then((r) => r.json())
            .then((j) => {
                const d = j && j.code === 0 && j.data;
                if (!d) return;
                if (d.ready && d.cues && d.cues.length) { info = d; return; }
                // 后端明确失败（无视频流/无 ffmpeg/路径不允许）→ 停止轮询，别空转
                if (d.status === 'failed') return;
                // 未就绪：后端已顺手触发生成，这里轮询几次
                if (left > 0) {
                    pollTimer = setTimeout(() => fetchInfo(videoPath, left - 1), POLL_MS);
                }
            })
            .catch(() => { /* 静默：hover 缩略图是增强功能，失败不打扰 */ });
    }

    function clear() {
        info = null;
        hide();
        clearTimeout(pollTimer);
    }

    window.PlayerThumb = { load, clear, isReady: () => !!(info && info.cues && info.cues.length) };
})();

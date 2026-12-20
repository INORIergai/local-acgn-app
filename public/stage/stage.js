/* ==========================================================================
   ORIKA Stage v4 · 沉浸剧场真数据 + 物理手感微交互（投篮命中感）
   - 打分：琴键音阶 + Canvas 物理星火 + 海报落印 + 5星鎏金扫光彩蛋（直写 /api/movie/rating/:id）
   - 收藏：红心抛物线飞射入框 + 海报受击微晃接球 + 典藏徽章点亮
   - 播放：影院聚光灯推进拉幕入场
   ========================================================================== */
(function () {
  'use strict';

  const TYPE_LABEL = {
    all: '全部',
    cartoon: '番剧',
    film: '电影',
    comic: '漫画',
    novel: '小说',
    jav: 'AV',
    anime: '里番'
  };

  const PALETTES = [
    { id: 'twilight', label: '暮蓝剧场' },
    { id: 'espresso', label: '暖咖胶片' },
    { id: 'washi', label: '晨雾和纸' }
  ];

  const RATE_TEXT = {
    1: '1★ 留档',
    2: '2★ 一般',
    3: '3★ 佳作',
    4: '4★ 力荐',
    5: '5★ 殿堂神作'
  };

  const PENTATONIC = [523.25, 587.33, 659.25, 783.99, 880.0]; // C5 D5 E5 G5 A5

  const state = {
    type: 'all',
    filter: 'all',
    sort: 'lastplay',
    page: 1,
    pageSize: 60,
    total: 0,
    items: [],
    activeIdx: 0,
    progressMap: {},
    mode: 'theater',
    soundOn: localStorage.getItem('orika_stage_sound') !== '0',
    searchTimer: null,
    similarMode: false,
    similarItems: [],
    similarSourceId: null,
    similarSourceTitle: '',
    continueMode: false,
    smartRailMode: '',
    smartRailItems: [],
    wallQuery: '',
    wallMinRate: 0,
    wallSeriesMode: false,
    wallSeriesList: [],
    wallActiveSerial: '',
    wallSeriesItems: [],
    wallBatchMode: false,
    wallSelectedIds: new Set(),
    searchAiMode: false,
    ambientMode: 'off',
    zenMode: false,
    playbackRate: 1,
    onlineStageMode: false,
    isOnlineShowcase: false
  };

  const $ = id => document.getElementById(id);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // 多路径海报候选生成器：兼容磁盘绝对路径（poster-file）、缓存哈希文件（poster/:hash）与远程代理（poster/proxy）
  function getPosterCandidates(movie) {
    if (!movie) return [];
    const urls = [];
    const pushUnique = u => { if (u && !urls.includes(u)) urls.push(u); };
    const addPathCandidate = raw => {
      if (!raw) return;
      const s = String(raw).trim();
      if (!s) return;
      if (s.startsWith('/api/') || s.startsWith('data:')) {
        pushUnique(s);
        return;
      }
      if (s.startsWith('//')) {
        pushUnique(`/api/movie/poster/proxy?url=${encodeURIComponent('https:' + s)}`);
        return;
      }
      if (/^https?:\/\//i.test(s)) {
        pushUnique(`/api/movie/poster/proxy?url=${encodeURIComponent(s)}`);
        return;
      }
      if (/^[A-Za-z]:[\\/]/.test(s)) {
        pushUnique(`/api/movie/poster-file?path=${encodeURIComponent(s)}`);
        const base = s.split(/[\\/]/).pop();
        if (base) pushUnique(`/api/movie/poster/${encodeURIComponent(base)}`);
        return;
      }
      /* 服务端 router.get('/poster/:hash') 只吃 basename（只在 cache/posters 里找），
         带路径前缀必定匹配不到 → 404 碎图。库里 localPosterPath 存的正是
         'cache/posters/<name>' 这种相对形式，所以这里只取文件名当主候选，
         整条路径留作兜底。与旧工作台（tags-ui.js）同口径。 */
      const parts = s.replace(/^\/+/, '').split(/[\\/]/).filter(Boolean);
      const base = parts[parts.length - 1] || '';
      if (base) pushUnique(`/api/movie/poster/${encodeURIComponent(base)}`);
      const enc = parts.map(encodeURIComponent).join('/');
      if (enc && enc !== encodeURIComponent(base)) pushUnique(`/api/movie/poster/${enc}`);
    };

    /* 字段口径（见 utils/agent/jobs.js 的注释，勿踩）：
       · posterPath       = 纯文件名 → /api/movie/poster/{name}
       · localPosterPath = 'cache/posters/<name>'，是**后端内部**相对路径，
         只能取 basename 当兜底，绝不能整条拼进 URL（带前缀必 404）。
       顺序：posterPath → cover → localPosterPath。 */
    addPathCandidate(movie.posterPath);
    addPathCandidate(movie.cover);
    addPathCandidate(movie.localPosterPath);
    return urls;
  }

  function getPosterUrl(movie) {
    return getPosterCandidates(movie)[0] || '';
  }

  window.orikaImgFallback = function (img) {
    if (!img) return;
    let list = [];
    try { list = JSON.parse(img.dataset.fallbacks || '[]'); } catch (_) {}
    if (list.length > 0) {
      const next = list.shift();
      img.dataset.fallbacks = JSON.stringify(list);
      img.src = next;
      return;
    }
    const title = img.dataset.fallbackTitle || img.alt || '暂无封面';
    const div = document.createElement('div');
    div.className = 'poster-fallback';
    div.textContent = title;
    img.replaceWith(div);
  };

  function renderPosterImg(movie, extraAttrs = '') {
    const title = (movie && (movie.title || movie.fileName)) || '暂无封面';
    const candidates = getPosterCandidates(movie);
    if (!candidates.length) {
      return `<div class="poster-fallback">${esc(title)}</div>`;
    }
    const first = candidates[0];
    const rest = candidates.slice(1);
    const fbAttr = rest.length ? ` data-fallbacks="${esc(JSON.stringify(rest))}"` : '';
    const extra = extraAttrs ? ` ${extraAttrs}` : '';
    return `<img src="${esc(first)}" alt="${esc(title)}" data-fallback-title="${esc(title)}"${fbAttr}${extra} onerror="window.orikaImgFallback(this)">`;
  }

  function formatDuration(sec) {
    const s = Number(sec) || 0;
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}小时 ${m}分` : `${m} 分钟`;
  }

  function typeText(t) {
    return TYPE_LABEL[String(t || '').toLowerCase()] || '媒体';
  }

  function isVideoType(t) {
    const k = String(t || '').toLowerCase();
    return k !== 'comic' && k !== 'novel';
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ===== 轻量级 Web Audio 交互音效（五声音阶 + 和弦 + 投篮命中音） =====
  let audioCtx = null;
  function playNote(freq, dur = 0.09, type = 'sine', vol = 0.055, delay = 0) {
    if (!state.soundOn) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const now = audioCtx.currentTime + delay;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    } catch (_) {}
  }

  function playFiveStarChord() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playNote(f, 0.42, 'triangle', 0.05, i * 0.055));
  }

  function playSwishAndHit() {
    playNote(440, 0.12, 'sine', 0.04, 0);
    playNote(660, 0.14, 'triangle', 0.055, 0.14);
    playNote(880, 0.18, 'sine', 0.05, 0.36);
  }

  // ===== Canvas 2D 物理粒子 & 抛物线投篮引擎（静止时完全休眠，零性能损耗） =====
  const fxCanvas = $('fxCanvas');
  const fxCtx = fxCanvas.getContext('2d');
  const particles = [];
  const projectiles = [];
  let fxRunning = false;

  function resizeFx() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fxCanvas.width = window.innerWidth * dpr;
    fxCanvas.height = window.innerHeight * dpr;
    fxCanvas.style.width = window.innerWidth + 'px';
    fxCanvas.style.height = window.innerHeight + 'px';
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeFx();
  window.addEventListener('resize', resizeFx);

  function wakeFx() {
    if (fxRunning) return;
    fxRunning = true;
    requestAnimationFrame(tickFx);
  }

  function spawnBurst(x, y, count = 22, colors = ['#e5c690', '#fff4d6', '#d89b6a'], spread = 5.5) {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const spd = (0.35 + Math.random() * 0.85) * spread;
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 1.4,
        gravity: 0.13,
        life: 1,
        decay: 0.022 + Math.random() * 0.018,
        size: 2.2 + Math.random() * 3.2,
        color: colors[i % colors.length],
        shape: Math.random() > 0.45 ? 'star' : 'circle'
      });
    }
    wakeFx();
  }

  function spawnGoldenStardust(rect) {
    const colors = ['#f6dc9c', '#fff6dc', '#e5b96b'];
    for (let i = 0; i < 36; i++) {
      particles.push({
        x: rect.left + Math.random() * rect.width,
        y: rect.bottom - Math.random() * rect.height * 0.4,
        vx: (Math.random() - 0.5) * 1.4,
        vy: -(1.2 + Math.random() * 2.8),
        gravity: -0.015,
        life: 1,
        decay: 0.014 + Math.random() * 0.012,
        size: 2 + Math.random() * 3.4,
        color: colors[i % colors.length],
        shape: 'star'
      });
    }
    wakeFx();
  }

  // 通用物理抛射引擎：让按钮 A 发射实体能量/符号精准飞向目标 B，命中后触发因果反应
  function launchProjectile(sx, sy, tx, ty, opts = {}) {
    const arcH = opts.arcHeight ?? Math.max(95, Math.abs(tx - sx) * 0.26);
    const cx = (sx + tx) / 2;
    const cy = Math.min(sy, ty) - arcH;
    projectiles.push({
      t: 0,
      dur: opts.dur || 0.38,
      sx, sy, cx, cy, tx, ty,
      glyph: opts.glyph || '♥',
      color: opts.color || '#ff6b81',
      trailColor: opts.trailColor || '#e47484',
      burstColors: opts.burstColors || ['#ff6b81', '#ffd3da', '#e5c690'],
      fontSize: opts.fontSize || 18,
      trail: [],
      onHit: opts.onHit
    });
    wakeFx();
  }

  // 抛物线投篮：红心从收藏按钮飞进海报右上角并触发接球回弹
  function launchHeartArc(fromEl, toEl, onHit) {
    if (!fromEl || !toEl) { if (onHit) onHit(); return; }
    const a = fromEl.getBoundingClientRect();
    const b = toEl.getBoundingClientRect();
    launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + 28, b.top + 26, { dur: 0.42, onHit });
  }

  function drawStar(ctx, x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a1 = (i * 72 - 90) * Math.PI / 180;
      const a2 = ((i * 72) + 36 - 90) * Math.PI / 180;
      ctx.lineTo(x + Math.cos(a1) * r, y + Math.sin(a1) * r);
      ctx.lineTo(x + Math.cos(a2) * (r * 0.45), y + Math.sin(a2) * (r * 0.45));
    }
    ctx.closePath();
    ctx.fill();
  }

  function tickFx() {
    fxCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.gravity;
      p.vx *= 0.985;
      p.life -= p.decay;
      if (p.life <= 0) { particles.splice(i, 1); continue; }

      fxCtx.save();
      fxCtx.globalAlpha = Math.max(0, p.life);
      fxCtx.fillStyle = p.color;
      if (p.shape === 'star') drawStar(fxCtx, p.x, p.y, p.size * p.life * 1.4);
      else {
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
        fxCtx.fill();
      }
      fxCtx.restore();
    }

    for (let i = projectiles.length - 1; i >= 0; i--) {
      const pr = projectiles[i];
      pr.t += 1 / 60 / pr.dur;
      const t = Math.min(1, pr.t);
      const mt = 1 - t;
      const x = mt * mt * pr.sx + 2 * mt * t * pr.cx + t * t * pr.tx;
      const y = mt * mt * pr.sy + 2 * mt * t * pr.cy + t * t * pr.ty;
      pr.trail.push({ x, y });
      if (pr.trail.length > 12) pr.trail.shift();

      // 发光尾迹
      for (let k = 0; k < pr.trail.length; k++) {
        const pt = pr.trail[k];
        const ratio = (k + 1) / pr.trail.length;
        fxCtx.save();
        fxCtx.globalAlpha = ratio * 0.62;
        fxCtx.fillStyle = pr.trailColor || '#e47484';
        fxCtx.beginPath();
        fxCtx.arc(pt.x, pt.y, 2 + ratio * 4.5, 0, Math.PI * 2);
        fxCtx.fill();
        fxCtx.restore();
      }

      // 飞行符号本体
      fxCtx.save();
      fxCtx.font = `700 ${pr.fontSize || 18}px -apple-system, sans-serif`;
      fxCtx.textAlign = 'center';
      fxCtx.textBaseline = 'middle';
      fxCtx.shadowColor = pr.color || '#ff6b81';
      fxCtx.shadowBlur = 12;
      fxCtx.fillStyle = pr.color || '#ff6b81';
      fxCtx.fillText(pr.glyph || '♥', x, y);
      fxCtx.restore();

      if (t >= 1) {
        projectiles.splice(i, 1);
        spawnBurst(pr.tx, pr.ty, 22, pr.burstColors || ['#ff6b81', '#ffd3da', '#e5c690'], 5.2);
        if (pr.onHit) pr.onHit();
      }
    }

    if (particles.length > 0 || projectiles.length > 0) {
      requestAnimationFrame(tickFx);
    } else {
      fxRunning = false;
    }
  }

  // ===== 横竖版画框自适应 =====
  function applyStageOrientation(imgEl, boxEl) {
    if (!imgEl || !boxEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
    const ratio = imgEl.naturalWidth / imgEl.naturalHeight;
    boxEl.classList.remove('is-landscape', 'is-square');
    const tag = boxEl.querySelector('.orient-tag');
    if (ratio > 1.15) {
      const clamped = Math.min(1.85, Math.max(1.32, ratio));
      boxEl.style.setProperty('--nat-ratio', clamped.toFixed(3));
      boxEl.classList.add('is-landscape');
      if (tag) tag.textContent = '横版宽幅';
    } else if (ratio >= 0.88) {
      boxEl.classList.add('is-square');
      if (tag) tag.textContent = '方幅封面';
    } else {
      boxEl.style.removeProperty('--nat-ratio');
      if (tag) tag.textContent = '竖版海报';
    }
  }

  function bindAutoOrient(container, selector) {
    container.querySelectorAll(selector).forEach(el => {
      const img = el.querySelector('img');
      if (!img) return;
      const check = () => {
        if (!img.naturalWidth || !img.naturalHeight) return;
        const ratio = Math.max(0.58, Math.min(1.85, img.naturalWidth / img.naturalHeight));
        el.style.setProperty('--nat-ratio', ratio.toFixed(3));
        el.classList.toggle('is-landscape', ratio > 1.12);
        el.classList.toggle('is-square', ratio >= 0.9 && ratio <= 1.12);
      };
      if (img.complete && img.naturalWidth) check();
      img.addEventListener('load', check);
    });
  }

  // ===== v21 右上角私密分区锁（AV/影片 + 里番 上锁隐藏 + A+B=C 物理联动） =====
  const PRIVATE_TYPES = new Set(['jav', 'anime']);
  const privacyLock = {
    locked: false,
    backendProtected: { jav: false, anime: false }
  };

  function isPrivateItem(m) {
    return !!(m && PRIVATE_TYPES.has(String(m.type || '').toLowerCase()));
  }

  function syncLockHudVisual(animate = false) {
    const btn = $('sectionLockBtn');
    const lbl = $('sectionLockLabel');
    if (btn) {
      btn.classList.toggle('is-locked', privacyLock.locked);
      if (animate) {
        btn.classList.remove('lock-snap', 'lock-spring');
        void btn.offsetWidth;
        btn.classList.add(privacyLock.locked ? 'lock-snap' : 'lock-spring');
      }
    }
    if (lbl) lbl.textContent = privacyLock.locked ? '已上锁' : '私密锁';
  }

  function applyPrivacyLock(nextLocked, animate = true) {
    const prev = privacyLock.locked;
    privacyLock.locked = !!nextLocked;
    localStorage.setItem('orika_stage_privacy_locked', privacyLock.locked ? '1' : '0');
    syncLockHudVisual(animate);

    const lockBtn = $('sectionLockBtn');
    const lockRect = lockBtn ? lockBtn.getBoundingClientRect() : null;
    const privateBtns = Array.from(document.querySelectorAll('#typeBar .type-btn[data-type="jav"], #typeBar .type-btn[data-type="anime"]'));
    const museBtn = $('dockMuse');

    if (privacyLock.locked) {
      if (animate && !prev && lockRect) {
        playNote(155, 0.08, 'triangle', 0.06);
        playNote(98, 0.14, 'sine', 0.055, 0.045);
        privateBtns.forEach((b, idx) => {
          const r = b.getBoundingClientRect();
          if (r.width > 0) {
            launchProjectile(r.left + r.width / 2, r.top + r.height / 2, lockRect.left + lockRect.width / 2, lockRect.top + lockRect.height / 2, {
              dur: 0.34,
              glyph: '✦',
              color: '#9fb4cc',
              trailColor: '#7a94b4',
              burstColors: ['#e5c690', '#9fb4cc', '#dce6f2'],
              fontSize: 15,
              onHit: idx === 0 ? () => {
                spawnBurst(lockRect.left + lockRect.width / 2, lockRect.top + lockRect.height / 2, 16, ['#e5c690', '#9fb4cc'], 4.2);
              } : null
            });
          }
        });
      }
      privateBtns.forEach(b => b.classList.add('section-locked-out'));
      if (museBtn) museBtn.classList.add('section-locked-out');
      if (PRIVATE_TYPES.has(state.type)) {
        state.type = 'all';
        document.querySelectorAll('#typeBar .type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === 'all'));
      }
      if (state.mode === 'muse') switchMode('theater');
      if (animate && !prev) toast('已上锁 · AV 与里番已隐藏，主舞台自动呈现可直看内容');
    } else {
      privateBtns.forEach(b => {
        b.classList.remove('section-locked-out');
        if (animate && prev) {
          b.classList.remove('section-unfurl');
          void b.offsetWidth;
          b.classList.add('section-unfurl');
        }
      });
      if (museBtn) museBtn.classList.remove('section-locked-out');
      if (animate && prev && lockRect) {
        playNote(523.25, 0.07, 'triangle', 0.04);
        playNote(783.99, 0.14, 'sine', 0.045, 0.06);
        const bar = $('typeBar');
        const br = bar ? bar.getBoundingClientRect() : null;
        if (br) {
          launchProjectile(lockRect.left + lockRect.width / 2, lockRect.top + lockRect.height / 2, br.right - 60, br.top + br.height / 2, {
            dur: 0.34,
            glyph: '✦',
            color: '#ffe6a3',
            trailColor: '#e5c690',
            burstColors: ['#fff4d6', '#e5c690', '#9cd4a5'],
            fontSize: 16
          });
        }
        toast('私密放映厅已解锁 · 全部片库已展开');
      }
    }
    if (animate && prev !== privacyLock.locked) loadLibrary(false);
  }

  function openVaultUnlockModal() {
    const ov = $('vaultLockOverlay');
    const inp = $('vaultLockPwdInput');
    const err = $('vaultLockErr');
    if (!ov || !inp) return;
    if (err) err.textContent = '';
    inp.value = '';
    ov.classList.add('open');
    setTimeout(() => inp.focus(), 60);
  }

  async function handleVaultUnlockSubmit() {
    const inp = $('vaultLockPwdInput');
    const err = $('vaultLockErr');
    const pwd = inp ? inp.value.trim() : '';
    if (!pwd) { if (err) err.textContent = '请输入分区解锁密码'; return; }
    try {
      const targets = ['jav', 'anime'].filter(k => privacyLock.backendProtected[k]);
      for (const view of targets) {
        const r = await fetch('/api/auth/section/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ view, password: pwd })
        }).then(x => x.json());
        if (r.code !== 0) {
          if (err) err.textContent = r.msg || '密码不正确';
          playNote(210, 0.1, 'sawtooth', 0.035);
          return;
        }
      }
      $('vaultLockOverlay').classList.remove('open');
      applyPrivacyLock(false, true);
    } catch (_) {
      if (err) err.textContent = '校验失败，请重试';
    }
  }

  async function initPrivacyLock() {
    try {
      const r = await fetch('/api/auth/sections').then(x => x.json()).catch(() => null);
      const sec = (r && r.code === 0 && r.data && r.data.sections) || {};
      privacyLock.backendProtected.jav = !!sec.jav;
      privacyLock.backendProtected.anime = !!sec.anime;
    } catch (_) {}
    const saved = localStorage.getItem('orika_stage_privacy_locked');
    const shouldLock = saved === '1' || (saved === null && (privacyLock.backendProtected.jav || privacyLock.backendProtected.anime));
    applyPrivacyLock(shouldLock, false);

    if ($('sectionLockBtn')) {
      $('sectionLockBtn').onclick = () => {
        if (!privacyLock.locked) {
          applyPrivacyLock(true, true);
        } else if (privacyLock.backendProtected.jav || privacyLock.backendProtected.anime) {
          openVaultUnlockModal();
        } else {
          applyPrivacyLock(false, true);
        }
      };
    }
    if ($('closeVaultLockBtn')) $('closeVaultLockBtn').onclick = () => $('vaultLockOverlay').classList.remove('open');
    if ($('vaultLockOverlay')) $('vaultLockOverlay').onclick = e => { if (e.target.id === 'vaultLockOverlay') $('vaultLockOverlay').classList.remove('open'); };
    if ($('vaultLockSubmitBtn')) $('vaultLockSubmitBtn').onclick = handleVaultUnlockSubmit;
    if ($('vaultLockPwdInput')) $('vaultLockPwdInput').onkeydown = e => { if (e.key === 'Enter') handleVaultUnlockSubmit(); };
  }

  // ===== 加载真实数据 =====
  async function loadProgressMap() {
    try {
      const r = await fetch('/api/movie/progress-map');
      const d = await r.json();
      if (d.code === 0 && d.data) state.progressMap = d.data;
    } catch (_) {}
  }

  function safeApiList(d) {
    if (!d || d.code !== 0) return [];
    const data = d.data;
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.items)) return data.items;
    if (data && Array.isArray(data.list)) return data.list;
    if (data && Array.isArray(data.series)) return data.series;
    return [];
  }

  async function fetchOnlineShowcase(catType) {
    const out = [];
    const seen = new Set();
    const pushItem = item => {
      if (!item || !item.title) return;
      const key = `${item.type}:${String(item.title).trim().toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };

    try {
      if (catType === 'comic' || catType === 'novel') {
        const readKind = catType === 'comic' ? 'manga' : 'novel';
        const label = catType === 'comic' ? '在线漫画' : '在线轻小说';
        const [posRes, adRes] = await Promise.all([
          fetch('/api/media-source/reading/positions').then(r => r.json()).catch(() => null),
          fetch('/api/media-source/reading/adapters').then(r => r.json()).catch(() => null)
        ]);
        const posList = safeApiList(posRes).filter(x => (x.kind || 'novel') === readKind);
        posList.slice(0, 12).forEach((b, i) => pushItem({
          id: `ol_rp_${catType}_${i}`,
          title: b.title || b.bookName || '未命名作品',
          type: catType,
          posterPath: b.cover || '',
          overview: b.chapterName ? `上次读到：${b.chapterName}（进度 ${b.percent || 0}%）` : `${label}书架在读，点击立即续读`,
          releaseDate: b.adapter || label,
          _isOnline: true,
          _onlineKind: 'continue-read',
          _onlineSourceLabel: `${label} · 续读`,
          _onlineBadge: b.chapterName || (b.percent ? `已读 ${b.percent}%` : '在读'),
          _onlinePercent: Number(b.percent || 0),
          _onlineRaw: b
        }));
        const adapters = safeApiList(adRes).filter(a => (a.kind || 'novel') === readKind);
        if (adapters.length) {
          const firstAd = adapters[0];
          const catRes = await fetch(`/api/media-source/reading/catalog?adapter=${encodeURIComponent(firstAd.id)}`).then(r => r.json()).catch(() => null);
          safeApiList(catRes).slice(0, 20).forEach((b, i) => pushItem({
            id: `ol_rc_${catType}_${i}`,
            title: b.title || b.name || '未命名作品',
            type: catType,
            posterPath: b.cover || b.poster || '',
            overview: b.description || b.intro || b.author || `来自「${firstAd.name || firstAd.id}」的实时在线书源，免下载即点即读`,
            releaseDate: b.author || firstAd.name || label,
            _isOnline: true,
            _onlineKind: 'reading-catalog',
            _onlineSourceLabel: firstAd.name || label,
            _onlineBadge: b.latestChapter || b.status || '在线直读',
            _onlinePercent: 0,
            _adapter: firstAd.id,
            _onlineRaw: { ...b, adapter: firstAd.id }
          }));
        }
        return out;
      }

      if (catType === 'film') {
        const [hgRes, filmRes] = await Promise.all([
          fetch('/api/hongguo/discover').then(r => r.json()).catch(() => null),
          fetch('/api/media-source/browse?kind=film').then(r => r.json()).catch(() => null)
        ]);
        safeApiList(hgRes).slice(0, 12).forEach((h, i) => pushItem({
          id: `ol_hg_${h.id || i}`,
          title: h.title || h.name,
          type: 'film',
          posterPath: h.cover || h.poster || '',
          overview: h.description || h.intro || `${h.episodeCount ? `共 ${h.episodeCount} 集 · ` : ''}红果热门短剧，点击立即选集播放`,
          releaseDate: h.score ? `${h.score}分` : (h.episodeCount ? `${h.episodeCount}集` : '短剧'),
          _isOnline: true,
          _onlineKind: 'hongguo',
          _onlineSourceLabel: '红果短剧',
          _onlineBadge: Array.isArray(h.tags) && h.tags.length ? h.tags.slice(0, 2).join(' · ') : '在线热播',
          _onlinePercent: 0,
          _onlineRaw: h
        }));
        safeApiList(filmRes).slice(0, 16).forEach((it, i) => pushItem({
          id: `ol_msf_${i}`,
          title: it.title || it.name,
          type: 'film',
          posterPath: it.cover || it.poster || '',
          overview: it.remarks || it.description || `来自「${it.sourceName || it.sourceId || '全网片源'}」的在线影视，即点即播`,
          releaseDate: it.year || it.remarks || '在线影视',
          _isOnline: true,
          _onlineKind: 'anime-source',
          _onlineSourceLabel: it.sourceName || '在线片源',
          _onlineBadge: it.remarks || '高清在线',
          _onlinePercent: 0,
          _onlineRaw: it
        }));
        return out;
      }

      if (catType === 'cartoon') {
        const [biliRes, msRes, serRes] = await Promise.all([
          fetch('/api/bilibili/catalog').then(r => r.json()).catch(() => null),
          fetch('/api/media-source/browse?kind=anime').then(r => r.json()).catch(() => null),
          fetch('/api/series/list').then(r => r.json()).catch(() => null)
        ]);
        safeApiList(biliRes).slice(0, 14).forEach((it, i) => pushItem({
          id: `ol_bili_${it.seasonId || i}`,
          title: it.title || it.name,
          type: 'cartoon',
          posterPath: it.cover || it.pic || '',
          overview: it.subTitle || it.index_show || 'B站热播番剧 · 支持跨源免下载即时选集播放',
          releaseDate: it.badge || it.index_show || 'B站番剧',
          _isOnline: true,
          _onlineKind: 'bili',
          _onlineSourceLabel: 'B站番剧',
          _onlineBadge: it.index_show || it.badge || '热播中',
          _onlinePercent: 0,
          _onlineRaw: it
        }));
        safeApiList(msRes).slice(0, 12).forEach((it, i) => pushItem({
          id: `ol_msa_${i}`,
          title: it.title || it.name,
          type: 'cartoon',
          posterPath: it.cover || it.poster || '',
          overview: it.remarks || it.description || `来自「${it.sourceName || it.sourceId || '全网番源'}」实时刮取的在线番剧`,
          releaseDate: it.year || it.remarks || '在线番源',
          _isOnline: true,
          _onlineKind: 'anime-source',
          _onlineSourceLabel: it.sourceName || '在线番源',
          _onlineBadge: it.remarks || '更新中',
          _onlinePercent: 0,
          _onlineRaw: it
        }));
        safeApiList(serRes).slice(0, 8).forEach((it, i) => pushItem({
          id: `ol_ser_${it.id || i}`,
          title: it.title || it.name,
          type: 'cartoon',
          posterPath: it.cover || it.poster || '',
          overview: it.overview || it.subtitle || '跨源追番索引 · 点击立即搜索可用线路开播',
          releaseDate: it.year || '番剧索引',
          _isOnline: true,
          _onlineKind: 'series',
          _onlineSourceLabel: '追番片库',
          _onlineBadge: it.status || '可直播',
          _onlinePercent: 0,
          _onlineRaw: it
        }));
        return out;
      }

      // 'all': 混合在线首发大舞台（续看/续读 + B站热番 + 红果短剧 + 实时番剧源 + 在线漫画/轻小说）
      const [contRes, biliRes, hgRes, msRes, adRes] = await Promise.all([
        fetch('/api/online/continue?rank=1').then(r => r.json()).catch(() => null),
        fetch('/api/bilibili/catalog').then(r => r.json()).catch(() => null),
        fetch('/api/hongguo/discover').then(r => r.json()).catch(() => null),
        fetch('/api/media-source/browse?kind=anime').then(r => r.json()).catch(() => null),
        fetch('/api/media-source/reading/adapters').then(r => r.json()).catch(() => null)
      ]);
      const contData = (contRes && contRes.code === 0 && contRes.data) ? contRes.data : {};
      const merged = Array.isArray(contData.merged) ? contData.merged : [];
      merged.slice(0, 6).forEach((c, i) => {
        const isRead = c.media === 'reading' || c.media === 'book' || c.kind === 'manga' || c.kind === 'novel' || c.type === 'comic' || c.type === 'novel' || !!c.bookUrl;
        const t = isRead ? ((c.kind === 'manga' || c.type === 'comic') ? 'comic' : 'novel') : 'cartoon';
        pushItem({
          id: `ol_cont_${i}`,
          title: c.title || c.seriesTitle || c.bookName || '最近在线记录',
          type: t,
          posterPath: c.posterPath || c.cover || c.poster || '',
          overview: c.chapterName ? `上次读到：${c.chapterName}` : (c.episodeName ? `上次看到：${c.episodeName}` : '最近在线观看 / 阅读进度，点击无缝继续'),
          releaseDate: isRead ? '在线续读' : '在线续看',
          _isOnline: true,
          _onlineKind: isRead ? 'continue-read' : 'continue-video',
          _onlineSourceLabel: isRead ? '在线续读' : '在线续看',
          _onlineBadge: c.percent ? `进度 ${Math.round(c.percent)}%` : '最近在看',
          _onlinePercent: Math.round(Number(c.percent || 0)),
          _onlineRaw: c
        });
      });
      safeApiList(biliRes).slice(0, 8).forEach((it, i) => pushItem({
        id: `ol_bili_${it.seasonId || i}`,
        title: it.title || it.name,
        type: 'cartoon',
        posterPath: it.cover || it.pic || '',
        overview: it.subTitle || it.index_show || 'B站热门番剧 · 免下载打开即看',
        releaseDate: it.badge || it.index_show || 'B站番剧',
        _isOnline: true,
        _onlineKind: 'bili',
        _onlineSourceLabel: 'B站番剧',
        _onlineBadge: it.index_show || it.badge || '热播',
        _onlinePercent: 0,
        _onlineRaw: it
      }));
      safeApiList(hgRes).slice(0, 6).forEach((h, i) => pushItem({
        id: `ol_hg_${h.id || i}`,
        title: h.title || h.name,
        type: 'film',
        posterPath: h.cover || h.poster || '',
        overview: h.description || h.intro || `${h.episodeCount ? `共 ${h.episodeCount} 集 · ` : ''}红果热门短剧，即点即播`,
        releaseDate: h.score ? `${h.score}分` : (h.episodeCount ? `${h.episodeCount}集` : '短剧'),
        _isOnline: true,
        _onlineKind: 'hongguo',
        _onlineSourceLabel: '红果短剧',
        _onlineBadge: Array.isArray(h.tags) && h.tags.length ? h.tags.slice(0, 2).join(' · ') : '热播短剧',
        _onlinePercent: 0,
        _onlineRaw: h
      }));
      safeApiList(msRes).slice(0, 6).forEach((it, i) => pushItem({
        id: `ol_msa_${i}`,
        title: it.title || it.name,
        type: 'cartoon',
        posterPath: it.cover || it.poster || '',
        overview: it.remarks || it.description || `来自「${it.sourceName || it.sourceId || '全网番源'}」的实时在线番剧`,
        releaseDate: it.year || it.remarks || '在线番源',
        _isOnline: true,
        _onlineKind: 'anime-source',
        _onlineSourceLabel: it.sourceName || '在线番源',
        _onlineBadge: it.remarks || '最新更新',
        _onlinePercent: 0,
        _onlineRaw: it
      }));
      // 同步拉取在线漫画与轻小说实时书源，让「全部」也带真实漫书海报
      const allAdapters = safeApiList(adRes);
      const mangaAd = allAdapters.find(a => a.kind === 'manga');
      const novelAd = allAdapters.find(a => a.kind === 'novel');
      const [mCat, nCat] = await Promise.all([
        mangaAd ? fetch(`/api/media-source/reading/catalog?adapter=${encodeURIComponent(mangaAd.id)}`).then(r => r.json()).catch(() => null) : Promise.resolve(null),
        novelAd ? fetch(`/api/media-source/reading/catalog?adapter=${encodeURIComponent(novelAd.id)}`).then(r => r.json()).catch(() => null) : Promise.resolve(null)
      ]);
      safeApiList(mCat).slice(0, 5).forEach((b, i) => pushItem({
        id: `ol_all_m_${i}`,
        title: b.title || b.name,
        type: 'comic',
        posterPath: b.cover || b.poster || '',
        overview: b.description || b.intro || b.author || `来自「${mangaAd.name || mangaAd.id}」的在线漫画，免下载即点即读`,
        releaseDate: b.author || mangaAd.name || '在线漫画',
        _isOnline: true,
        _onlineKind: 'reading-catalog',
        _onlineSourceLabel: mangaAd.name || '在线漫画',
        _onlineBadge: b.latestChapter || b.status || '在线漫画',
        _onlinePercent: 0,
        _adapter: mangaAd.id,
        _onlineRaw: { ...b, adapter: mangaAd.id }
      }));
      safeApiList(nCat).slice(0, 5).forEach((b, i) => pushItem({
        id: `ol_all_n_${i}`,
        title: b.title || b.name,
        type: 'novel',
        posterPath: b.cover || b.poster || '',
        overview: b.description || b.intro || b.author || `来自「${novelAd.name || novelAd.id}」的在线轻小说，免下载即点即读`,
        releaseDate: b.author || novelAd.name || '在线轻小说',
        _isOnline: true,
        _onlineKind: 'reading-catalog',
        _onlineSourceLabel: novelAd.name || '在线轻小说',
        _onlineBadge: b.latestChapter || b.status || '在线小说',
        _onlinePercent: 0,
        _adapter: novelAd.id,
        _onlineRaw: { ...b, adapter: novelAd.id }
      }));
    } catch (_) {}
    return out;
  }

  function launchOnlineItem(m) {
    if (!m || !m._isOnline) return;
    const O = window.ORIKA_ONLINE;
    if (!O) { switchMode('online'); return; }
    const raw = m._onlineRaw || {};
    playNote(659.25, 0.08, 'triangle', 0.04);
    if (m._onlineKind === 'hongguo' && O.openHongguoEpisodes) {
      O.openHongguoEpisodes(raw.id || raw.seriesId, m.title);
      return;
    }
    if (m._onlineKind === 'bili' && O.openBiliActionDrawer) {
      O.openBiliActionDrawer(raw);
      return;
    }
    if (m._onlineKind === 'anime-source' && raw.sourceId && (raw.detailUrl || raw.url) && O.openAnimeEpisodes) {
      O.openAnimeEpisodes(raw.sourceId, raw.detailUrl || raw.url, m.title);
      return;
    }
    if ((m._onlineKind === 'continue-read' || m._onlineKind === 'reading-catalog') && O.openReadingBook) {
      O.openReadingBook(raw.adapter || m._adapter, raw.bookUrl || raw.url, m.title, m.type === 'comic' ? 'manga' : 'novel', raw.chapterIndex || 0);
      return;
    }
    if (O.searchAnimeAndOpen) {
      O.searchAnimeAndOpen(m.title);
      return;
    }
    switchMode('online');
  }

  async function loadLibrary(append = false) {
    if (!append) state.page = 1;
    const canOnline = !PRIVATE_TYPES.has(state.type);
    if ($('stripOnlineBtn')) $('stripOnlineBtn').classList.toggle('active', state.onlineStageMode && canOnline);

    // 用户主动切换「▶ 在线直看」轨道时，直接以在线内容为主角
    if (!append && state.onlineStageMode && canOnline) {
      state.isOnlineShowcase = true;
      $('stripCounter').textContent = '正在拉取实时在线内容…';
      const onlineList = await fetchOnlineShowcase(state.type);
      state.items = onlineList;
      state.total = onlineList.length;
      state.activeIdx = 0;
      if ($('stripLabel')) $('stripLabel').textContent = `▶ 在线直看主舞台 · 免下载即点即看（${typeText(state.type)} · 共 ${onlineList.length} 部）`;
      renderHero();
      renderFilmstrip(true);
      if (state.mode === 'wall') renderWall();
      return;
    }

    const qs = new URLSearchParams({
      type: state.type,
      filter: state.filter,
      sort: state.sort,
      page: String(state.page),
      pageSize: String(state.pageSize)
    });
    /* ★ 私密锁：让**后端**先剔掉 AV/里番再分页。
       旧写法是后端先按 sort 取一页（60 条）、前端再过滤私密项 ——
       这一页里如果全是 AV/里番，过滤完就空了，界面什么都不剩。
       页面内切分类时看不出来（分类本身就避开了私密项），
       一 Ctrl+R 刷新（分类回到「全部」、排序回到最近观看）就必现空白。 */
    if (privacyLock.locked) qs.set('privacy', 'exclude');
    try {
      const r = await fetch(`/api/movie?${qs.toString()}`);
      const d = await r.json();
      if (d.code !== 0) throw new Error(d.msg || '加载失败');
      let list = Array.isArray(d.data) ? d.data : [];
      if (privacyLock.locked) list = list.filter(m => !isPrivateItem(m));

      // 若当前非私密分类本地为空（例如已上锁的「全部」，或尚未下载本地文件的番剧/电影/漫画/小说），自动无缝切换为实时在线直看主舞台！
      if (!append && list.length === 0 && canOnline) {
        state.isOnlineShowcase = true;
        $('stripCounter').textContent = '本地暂无作品，正在接入实时在线内容…';
        const onlineList = await fetchOnlineShowcase(state.type);
        if (onlineList.length > 0) {
          state.items = onlineList;
          state.total = onlineList.length;
          state.activeIdx = 0;
          if ($('stripLabel')) $('stripLabel').textContent = `▶ 在线直看 · 当前分类自动呈现全网即播内容（${onlineList.length} 部，无需等待下载）`;
          renderHero();
          renderFilmstrip(true);
          if (state.mode === 'wall') renderWall();
          return;
        }
      }

      state.isOnlineShowcase = false;
      state.total = privacyLock.locked ? list.length : Number(d.total || list.length);
      state.items = append ? state.items.concat(list) : list;
      if (!append) state.activeIdx = 0;
      if (!state.similarMode && !state.continueMode && !state.smartRailMode && $('stripLabel')) {
        $('stripLabel').textContent = '滚轮 / 方向键 ← → / 点击下方封面切换主角，横竖版画框自动贴合原图';
      }

      renderHero();
      renderFilmstrip();
      if (state.mode === 'wall') renderWall();
    } catch (err) {
      $('heroInfo').innerHTML = `
        <div class="eyebrow-pill">连接提示</div>
        <h1 class="hero-title">暂未读取到片库数据</h1>
        <p class="hero-overview">${esc(err.message)}。请确认本地服务已运行，或点击「原版工作台」查看状态。</p>
      `;
    }
  }

  function renderStampHtml(rating, animate = false) {
    const r = Math.round(Number(rating) || 0);
    if (r < 1) return '';
    const clamped = Math.min(5, r);
    return `<div class="rating-stamp ${clamped === 5 ? 'tier-5' : ''} ${animate ? 'slam' : ''}" id="posterStamp">${RATE_TEXT[clamped]}</div>`;
  }

  // ===== 渲染沉浸剧场主角 =====
  async function renderEmptyCategoryBridge(catType) {
    const box = $('stagePosterBox');
    const info = $('heroInfo');
    const isRead = catType === 'comic' || catType === 'novel';
    const readKind = catType === 'comic' ? 'manga' : 'novel';
    const label = typeText(catType);
    info.innerHTML = `
      <div class="eyebrow-pill">${esc(label)} · 书架与在线联动</div>
      <h1 class="hero-title">本地${esc(label)}库暂未扫入作品</h1>
      <p class="hero-overview" id="emptyCatDesc">正在检测本地配置目录与在线阅读进度…</p>
      <div class="cta-row" style="margin-top:14px;">
        <button class="btn-play" id="emptyScanCatBtn">立即扫描本地${esc(label)}</button>
        <button class="btn-soft" id="emptyGoOnlineBtn">${isRead ? `前往在线${esc(label)}大厅 →` : '前往在线片源大厅 →'}</button>
        <button class="btn-soft" id="emptyBackAllBtn">回到全部片库</button>
      </div>
    `;
    box.classList.remove('is-landscape', 'is-square');
    box.innerHTML = `<div class="poster-fallback empty-bridge-card"><div class="eb-glyph">${isRead ? 'BOOK' : 'REEL'}</div><div class="eb-title">${esc(label)}空架待入库</div><div class="eb-sub">支持扫描本地目录或无缝续读在线书架</div></div>`;
    $('stripCounter').textContent = '0 / 0';
    $('filmstrip').innerHTML = '';

    if ($('emptyBackAllBtn')) $('emptyBackAllBtn').onclick = () => {
      const allBtn = document.querySelector('#typeBar .type-btn[data-type="all"]');
      if (allBtn) allBtn.click();
    };
    if ($('emptyGoOnlineBtn')) $('emptyGoOnlineBtn').onclick = () => {
      switchMode('online');
      if (window.ORIKA_ONLINE && window.ORIKA_ONLINE.openChannel) {
        window.ORIKA_ONLINE.openChannel(isRead ? 'reading' : 'anime', isRead ? readKind : 'sources');
      }
    };
    if ($('emptyScanCatBtn')) $('emptyScanCatBtn').onclick = async () => {
      const btn = $('emptyScanCatBtn');
      btn.disabled = true;
      btn.textContent = `正在扫描本地${label}…`;
      playNote(523.25, 0.08, 'triangle', 0.04);
      try {
        const scanCat = catType === 'jav' ? 'movie' : catType;
        const r = await fetch(`/api/scanner/${encodeURIComponent(scanCat)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        }).then(x => x.json());
        toast(r.msg || `已启动本地${label}扫描`);
        setTimeout(() => { if (state.type === catType) loadLibrary(false); }, 2600);
      } catch (_) { toast('扫描启动失败'); }
      finally { btn.disabled = false; btn.textContent = `立即扫描本地${label}`; }
    };

    try {
      const [treeRes, contRes] = await Promise.all([
        isRead ? fetch(`/api/${catType}/tree`).then(r => r.json()).catch(() => null) : Promise.resolve(null),
        fetch('/api/online/continue?rank=1').then(r => r.json()).catch(() => null)
      ]);
      if (state.type !== catType) return;
      const roots = (treeRes && treeRes.code === 0 && treeRes.data && Array.isArray(treeRes.data.roots)) ? treeRes.data.roots : [];
      const reading = (contRes && contRes.code === 0 && contRes.data && Array.isArray(contRes.data.reading)) ? contRes.data.reading : [];
      const matchedOnline = isRead ? reading.filter(x => (x.kind || 'novel') === readKind) : [];
      const desc = $('emptyCatDesc');
      if (desc) {
        const rootText = roots.length ? `已配置本地目录：${roots.join(' · ')}（当前未检测到已入库文件，请确认磁盘已挂载后点击扫描）。` : `当前尚未扫描到本地${label}文件，可直接前往在线大厅检索或点上方按钮扫描。`;
        desc.textContent = matchedOnline.length ? `${rootText} 检测到你在在线书架有 ${matchedOnline.length} 本在读作品，下方胶片轨可直接点击续读！` : rootText;
      }
      if (matchedOnline.length && $('filmstrip')) {
        $('stripCounter').textContent = `在线书架在读 · ${matchedOnline.length} 本`;
        $('filmstrip').innerHTML = matchedOnline.map((b, idx) => `
          <div class="strip-item online-bridge-strip" data-ob-idx="${idx}">
            ${b.cover ? `<img src="/api/movie/poster/proxy?url=${encodeURIComponent(b.cover)}" alt="">` : `<div class="poster-fallback" style="font-size:12px;padding:8px;">${esc(b.title)}</div>`}
            <div class="strip-title">${esc(b.title)} · ${esc(b.chapterName || `${b.percent || 0}%`)}</div>
            ${b.percent ? `<div class="strip-prog"><i style="width:${b.percent}%"></i></div>` : ''}
          </div>
        `).join('');
        $('filmstrip').querySelectorAll('[data-ob-idx]').forEach(el => {
          el.onclick = () => {
            const b = matchedOnline[Number(el.dataset.obIdx)];
            if (b && window.ORIKA_ONLINE && window.ORIKA_ONLINE.openReadingBook) {
              window.ORIKA_ONLINE.openReadingBook(b.adapter, b.bookUrl, b.title, b.kind || readKind, b.chapterIndex || 0);
            }
          };
        });
      }
    } catch (_) {}
  }

  function renderOnlineHero(m, box) {
    const poster = getPosterUrl(m);
    const isRead = m.type === 'comic' || m.type === 'novel';
    const pct = Number(m._onlinePercent || 0);
    const eyebrow = pct > 0
      ? `在线续${isRead ? '读' : '看'} · ${m._onlineSourceLabel || '在线'} · ${pct}%`
      : `在线直看 · ${m._onlineSourceLabel || typeText(m.type)} · 免下载即开`;

    $('bgPosterLayer').style.backgroundImage = poster ? `url("${poster.replace(/"/g, '%22')}")` : 'none';

    const info = $('heroInfo');
    info.classList.remove('anim');
    void info.offsetWidth;
    info.classList.add('anim');

    info.innerHTML = `
      <div class="eyebrow-pill">${esc(eyebrow)}</div>
      <h1 class="hero-title">${esc(m.title)}</h1>
      <div class="meta-row">
        <span class="meta-chip">${esc(typeText(m.type))}</span>
        ${m._onlineSourceLabel ? `<span class="meta-chip">${esc(m._onlineSourceLabel)}</span>` : ''}
        ${m._onlineBadge ? `<span class="meta-chip">${esc(m._onlineBadge)}</span>` : ''}
        ${m.releaseDate && m.releaseDate !== m._onlineBadge ? `<span class="meta-chip">${esc(m.releaseDate)}</span>` : ''}
      </div>
      <p class="hero-overview">${esc(m.overview || '来自实时在线片源与书架，点击下方按钮立即选集播放或内嵌阅读。')}</p>
      ${pct > 0 ? `
        <div class="progress-box">
          <div class="progress-head">
            <span>在线进度</span>
            <span>${pct}%</span>
          </div>
          <div class="progress-track"><div class="progress-bar" style="width:${pct}%"></div></div>
        </div>` : ''}
      <div class="cta-row" style="margin-top:14px;">
        <button class="btn-play" id="heroOnlineLaunchBtn">${isRead ? '📖 立即在线阅读' : '▶ 立即在线观看'}</button>
        ${!isRead ? `<button class="btn-soft" id="heroOnlineAltBtn">跨源搜片 / 换源</button>` : ''}
        <button class="btn-soft" id="heroOnlineHubBtn">进入在线大厅 →</button>
        ${state.onlineStageMode ? `<button class="btn-soft" id="heroBackLocalBtn">← 切回本地片库</button>` : (state.type !== 'all' ? `<button class="btn-soft" id="heroScanLocalBtn">扫描本地${esc(typeText(state.type))}</button>` : '')}
      </div>
    `;

    const zoomBtnHtml = `<button class="poster-zoom-btn" id="posterZoomBtn" title="高清原比例赏析灯箱">⤢</button>`;
    box.classList.remove('is-landscape', 'is-square');
    box.innerHTML = `${renderPosterImg(m, 'id="heroPosterImg"')}${zoomBtnHtml}<span class="orient-tag"></span><div class="card-glare" id="cardGlare"></div>`;
    if ($('posterZoomBtn')) {
      $('posterZoomBtn').onclick = e => {
        e.stopPropagation();
        if (window.ORIKA_EXTRAS) window.ORIKA_EXTRAS.openLightbox(m);
      };
    }
    const img = $('heroPosterImg');
    if (img) {
      const onHeroLoad = () => {
        applyStageOrientation(img, box);
        const liveUrl = img.currentSrc || img.src;
        if (liveUrl) $('bgPosterLayer').style.backgroundImage = `url("${liveUrl.replace(/"/g, '%22')}")`;
      };
      img.addEventListener('load', onHeroLoad);
      if (img.complete && img.naturalWidth) onHeroLoad();
    }

    $('stripCounter').textContent = `在线直看 · ${state.activeIdx + 1} / ${state.items.length}`;

    if ($('heroOnlineLaunchBtn')) $('heroOnlineLaunchBtn').onclick = () => launchOnlineItem(m);
    if ($('heroOnlineAltBtn')) $('heroOnlineAltBtn').onclick = () => {
      if (window.ORIKA_ONLINE && window.ORIKA_ONLINE.searchAnimeAndOpen) window.ORIKA_ONLINE.searchAnimeAndOpen(m.title);
    };
    if ($('heroOnlineHubBtn')) $('heroOnlineHubBtn').onclick = () => {
      switchMode('online');
      if (window.ORIKA_ONLINE && window.ORIKA_ONLINE.openChannel) {
        if (isRead) window.ORIKA_ONLINE.openChannel('reading', m.type === 'comic' ? 'manga' : 'novel');
        else if (m._onlineKind === 'hongguo') window.ORIKA_ONLINE.openChannel('anime', 'hongguo');
        else if (m._onlineKind === 'bili') window.ORIKA_ONLINE.openChannel('anime', 'bili');
        else window.ORIKA_ONLINE.openChannel('anime', 'sources');
      }
    };
    if ($('heroBackLocalBtn')) $('heroBackLocalBtn').onclick = () => {
      state.onlineStageMode = false;
      loadLibrary(false);
    };
    if ($('heroScanLocalBtn')) $('heroScanLocalBtn').onclick = async () => {
      const scanCat = state.type === 'jav' ? 'movie' : state.type;
      try {
        const r = await fetch(`/api/scanner/${encodeURIComponent(scanCat)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' } }).then(x => x.json());
        toast(r.msg || `已启动本地${typeText(state.type)}扫描`);
      } catch (_) { toast('扫描启动失败'); }
    };
  }

  function renderHero() {
    const m = state.items[state.activeIdx];
    const box = $('stagePosterBox');
    if (!m) {
      renderEmptyCategoryBridge(state.type);
      return;
    }
    if (m._isOnline) {
      renderOnlineHero(m, box);
      return;
    }

    const poster = getPosterUrl(m);
    const pct = state.progressMap[m.id] || 0;
    const dur = formatDuration(m.duration);
    const isVid = isVideoType(m.type);
    const curRating = Math.min(5, Math.max(0, Math.round(Number(m.rating) || 0)));
    const eyebrow = pct > 0
      ? `正在续播 · 已看 ${pct}%`
      : (m.lastPlayTime ? '最近打开' : `${typeText(m.type)} · 共 ${state.total} 部`);

    $('bgPosterLayer').style.backgroundImage = poster ? `url("${poster.replace(/"/g, '%22')}")` : 'none';

    const info = $('heroInfo');
    info.classList.remove('anim');
    void info.offsetWidth;
    info.classList.add('anim');

    info.innerHTML = `
      <div class="eyebrow-pill">${esc(eyebrow)}</div>
      <h1 class="hero-title">${esc(m.title || m.fileName)}</h1>
      <div class="meta-row">
        <span class="meta-chip">${esc(typeText(m.type))}</span>
        ${m.avid ? `<span class="meta-chip">${esc(m.avid)}</span>` : ''}
        ${dur ? `<span class="meta-chip">${esc(dur)}</span>` : ''}
        ${m.releaseDate ? `<span class="meta-chip">${esc(m.releaseDate)}</span>` : ''}
        ${m.watched ? '<span class="meta-chip">已看</span>' : ''}
      </div>
      <div class="hero-cast-row" id="heroCastRow"></div>
      <p class="hero-overview">${esc(m.overview || m.plot || m.fileName || '')}</p>
      ${m.note ? `<button class="hero-note-quote" id="heroNoteQuote" title="点击编辑观影随笔">✎ ${esc(m.note)}</button>` : ''}
      ${pct > 0 ? `
        <div class="progress-box">
          <div class="progress-head">
            <span>播放进度</span>
            <span class="progress-head-right"><span>${pct}%</span><button class="progress-clear-btn" id="heroClearProgBtn" title="清除观看进度">✕ 清进度</button></span>
          </div>
          <div class="progress-track"><div class="progress-bar" style="width:${pct}%"></div></div>
        </div>` : ''}

      <!-- 物理琴键打分条 -->
      <div class="rate-bar" id="rateBar" aria-label="给作品打分">
        <div class="rate-stars" id="rateStars">
          ${[1, 2, 3, 4, 5].map(v => `
            <button class="rate-star ${v <= curRating ? 'lit' : ''}" data-v="${v}" title="打 ${v} 星">★</button>
          `).join('')}
        </div>
        <span class="rate-verdict ${curRating >= 4 ? 'high' : ''}" id="rateVerdict">
          ${curRating ? RATE_TEXT[curRating] : '点星评定'}
        </span>
      </div>

      <div class="cta-row">
        ${isVid
          ? `<button class="btn-play" id="heroPlayBtn">▶ ${pct > 0 ? '继续播放' : '立即播放'}</button>
             <button class="btn-soft" id="heroPotBtn">PotPlayer</button>`
          : `<a class="btn-play" style="text-decoration:none" href="${m.type === 'comic' ? `comic-reader.html?id=${m.id}` : (m.type === 'novel' ? `novel-reader.html?id=${m.id}` : 'library.html')}">📖 打开阅读器</a>`}
        <button class="btn-soft ${m.favorite ? 'liked' : ''}" id="heroLikeBtn">${m.favorite ? '♥ 已收藏' : '♡ 收藏'}</button>
        <button class="btn-soft" id="heroPlaylistBtn">+ 播单</button>
        <button class="btn-soft ${state.similarMode && state.similarSourceId === m.id ? 'liked' : ''}" id="heroSimilarBtn">✦ ${state.similarMode && state.similarSourceId === m.id ? '退出相似轨' : '相似推荐'}</button>
        <button class="btn-soft" id="heroAiBtn" title="AI 剧场助手：翻译 / 打标 / 导览 / 陪聊">✨ AI</button>
        <button class="btn-soft ${m.note ? 'liked' : ''}" id="heroNoteBtn">✎ ${m.note ? '已记随笔' : '随笔'}</button>
        <button class="btn-soft" id="heroCoverBtn" title="封面工作室：搜图 / 抽帧 / 锁定">🖼 换封面</button>
        <button class="btn-soft" id="heroInfoBtn">ⓘ 详情</button>
        <button class="btn-soft" id="heroWatchedBtn">${m.watched ? '已看' : '标为已看'}</button>
        <button class="btn-soft" id="heroFolderBtn">打开目录</button>
      </div>
    `;

    const favBadgeHtml = `<span class="poster-fav-badge ${m.favorite ? 'show' : ''}" id="posterFavBadge">♥ 典藏</span>`;
    const zoomBtnHtml = `<button class="poster-zoom-btn" id="posterZoomBtn" title="高清原比例赏析灯箱">⤢</button>`;
    const stampHtml = renderStampHtml(curRating, false);
    const overlayHtml = `${favBadgeHtml}${zoomBtnHtml}<span class="orient-tag"></span>${stampHtml}<div class="gold-sweep"></div><div class="card-glare" id="cardGlare"></div>`;

    box.classList.remove('is-landscape', 'is-square');
    box.innerHTML = `${renderPosterImg(m, 'id="heroPosterImg"')}${overlayHtml}`;
    const zoomBtn = $('posterZoomBtn');
    if (zoomBtn) {
      zoomBtn.onclick = e => {
        e.stopPropagation();
        if (window.ORIKA_EXTRAS) window.ORIKA_EXTRAS.openLightbox(m);
      };
    }
    const img = $('heroPosterImg');
    if (img) {
      const onHeroLoad = () => {
        applyStageOrientation(img, box);
        const liveUrl = img.currentSrc || img.src;
        if (liveUrl) $('bgPosterLayer').style.backgroundImage = `url("${liveUrl.replace(/"/g, '%22')}")`;
      };
      img.addEventListener('load', onHeroLoad);
      if (img.complete && img.naturalWidth) onHeroLoad();
    }

    if (!state.similarMode && !state.continueMode && !state.smartRailMode) {
      $('stripCounter').textContent = `${state.activeIdx + 1} / ${state.items.length}（库内共 ${state.total} 部）`;
    }

    bindRatingBar(m);
    renderHeroCastAndTags(m);

    if (isVid) {
      $('heroPlayBtn').onclick = () => launchCinemaPlay(m, $('heroPlayBtn'));
      $('heroPotBtn').onclick = () => openExternalPlayer(m, $('heroPotBtn'));
    }
    if ($('heroClearProgBtn')) {
      $('heroClearProgBtn').onclick = async () => {
        try {
          const r = await fetch(`/api/movie/progress/${m.id}/clear`, { method: 'POST' });
          const d = await r.json();
          if (d.code === 0) {
            delete state.progressMap[m.id];
            playNote(360, 0.08, 'sine', 0.03);
            toast('已清除播放进度');
            renderHero();
            renderFilmstrip();
          }
        } catch (_) { toast('清除进度失败'); }
      };
    }
    $('heroLikeBtn').onclick = () => triggerFavoriteWithArc(m, $('heroLikeBtn'));
    $('heroPlaylistBtn').onclick = () => window.ORIKA_MODULES && window.ORIKA_MODULES.openPlaylistPicker(m);
    $('heroSimilarBtn').onclick = () => triggerSimilarRail(m, $('heroSimilarBtn'));
    if ($('heroAiBtn')) $('heroAiBtn').onclick = () => window.ORIKA_STUDIO && window.ORIKA_STUDIO.openAiStudio(m);
    if ($('heroCoverBtn')) $('heroCoverBtn').onclick = () => window.ORIKA_STUDIO && window.ORIKA_STUDIO.openCoverStudio(m);
    if ($('heroNoteBtn')) $('heroNoteBtn').onclick = () => window.ORIKA_EXTRAS && window.ORIKA_EXTRAS.openNoteModal(m);
    if ($('heroNoteQuote')) $('heroNoteQuote').onclick = () => window.ORIKA_EXTRAS && window.ORIKA_EXTRAS.openNoteModal(m);
    if ($('heroInfoBtn')) $('heroInfoBtn').onclick = () => window.ORIKA_EXTRAS && window.ORIKA_EXTRAS.openInfoModal(m, false);
    $('heroWatchedBtn').onclick = async () => { await toggleWatched(m, $('heroWatchedBtn')); renderHero(); };
    $('heroFolderBtn').onclick = () => openFolder(m, $('heroFolderBtn'));

    if (!m._detailLoaded) {
      fetch(`/api/movie/${m.id}`).then(r => r.json()).then(d => {
        if (d.code === 0 && d.data) {
          Object.assign(m, d.data, { _detailLoaded: true });
          if (state.items[state.activeIdx] && state.items[state.activeIdx].id === m.id) {
            const ov = info.querySelector('.hero-overview');
            if (ov && (m.overview || m.plot)) ov.textContent = m.overview || m.plot;
            renderHeroCastAndTags(m);
            const nBtn = $('heroNoteBtn');
            if (nBtn && m.note) {
              nBtn.classList.add('liked');
              nBtn.textContent = '✎ 已记随笔';
            }
            if (m.note && !$('heroNoteQuote') && ov) {
              ov.insertAdjacentHTML('afterend', `<button class="hero-note-quote" id="heroNoteQuote" title="点击编辑观影随笔">✎ ${esc(m.note)}</button>`);
              if ($('heroNoteQuote')) $('heroNoteQuote').onclick = () => window.ORIKA_EXTRAS && window.ORIKA_EXTRAS.openNoteModal(m);
            }
          }
        }
      }).catch(() => {});
    }
  }

  function resolveAvatarUrl(avatar) {
    if (!avatar) return '';
    const s = String(avatar).trim();
    if (!s) return '';
    if (s.startsWith('/')) return s;
    if (/^https?:\/\//i.test(s)) return `/api/movie/poster/proxy?url=${encodeURIComponent(s)}`;
    return `/avatars/${encodeURIComponent(s.split(/[\\/]/).pop())}`;
  }

  // ===== v15 低饱和和纸标签色板（每个标签根据名称固定分配一种温润色纸，胶囊与贴纸严格同色） =====
  const TAG_STICKER_PALETTE = [
    { paper: '#e6c993', ink: '#2c2212', pillBg: 'rgba(230, 201, 147, 0.14)', pillBd: 'rgba(230, 201, 147, 0.42)', pillFg: '#eed6a7' },
    { paper: '#d998a2', ink: '#2c1519', pillBg: 'rgba(217, 152, 162, 0.14)', pillBd: 'rgba(217, 152, 162, 0.42)', pillFg: '#eab4bc' },
    { paper: '#9ac2b0', ink: '#14261f', pillBg: 'rgba(154, 194, 176, 0.14)', pillBd: 'rgba(154, 194, 176, 0.42)', pillFg: '#b7dac9' },
    { paper: '#9bb8d6', ink: '#13202e', pillBg: 'rgba(155, 184, 214, 0.14)', pillBd: 'rgba(155, 184, 214, 0.42)', pillFg: '#bcd4ec' },
    { paper: '#c4acd4', ink: '#22172b', pillBg: 'rgba(196, 172, 212, 0.14)', pillBd: 'rgba(196, 172, 212, 0.42)', pillFg: '#d9c6e6' },
    { paper: '#d8ab8c', ink: '#2c1b10', pillBg: 'rgba(216, 171, 140, 0.14)', pillBd: 'rgba(216, 171, 140, 0.42)', pillFg: '#eac3a8' },
    { paper: '#a5c4c9', ink: '#152528', pillBg: 'rgba(165, 196, 201, 0.14)', pillBd: 'rgba(165, 196, 201, 0.42)', pillFg: '#c2dce0' },
    { paper: '#c9c496', ink: '#262413', pillBg: 'rgba(201, 196, 150, 0.14)', pillBd: 'rgba(201, 196, 150, 0.42)', pillFg: '#dedab4' }
  ];

  function getTagColor(name) {
    const s = String(name || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return TAG_STICKER_PALETTE[Math.abs(h) % TAG_STICKER_PALETTE.length];
  }

  // 物理贴纸动效 A+B=C：对应颜色的标签纸从左侧飞出 → 「啪」地贴在海报上回弹 → 像油墨般印入封面消融
  function stickTagPaperToPoster(tagName, fromRect) {
    const box = $('stagePosterBox');
    if (!box) return;
    const b = box.getBoundingClientRect();
    const col = getTagColor(tagName);
    const startX = fromRect ? (fromRect.left + fromRect.width / 2) : (b.left - 180);
    const startY = fromRect ? (fromRect.top + fromRect.height / 2) : (b.top + b.height * 0.45);
    const landX = b.left + b.width * (0.28 + Math.random() * 0.42);
    const landY = b.top + b.height * (0.24 + Math.random() * 0.42);
    const tilt = (Math.random() * 14 - 7).toFixed(1);

    const paper = document.createElement('div');
    paper.className = 'tag-paper-sticker';
    paper.style.setProperty('--paper-bg', col.paper);
    paper.style.setProperty('--paper-ink', col.ink);
    paper.style.setProperty('--paper-tilt', `${tilt}deg`);
    paper.style.left = `${startX}px`;
    paper.style.top = `${startY}px`;
    paper.innerHTML = `<span class="tp-hash">#</span><span class="tp-text">${esc(tagName)}</span>`;
    document.body.appendChild(paper);

    playNote(493.88, 0.06, 'sine', 0.032);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        paper.classList.add('flying');
        paper.style.left = `${landX}px`;
        paper.style.top = `${landY}px`;
      });
    });

    // 阶段 2：「啪」地贴紧海报 + 海报轻微受击回弹
    setTimeout(() => {
      paper.classList.remove('flying');
      paper.classList.add('slapped');
      box.classList.remove('catch-hit');
      void box.offsetWidth;
      box.classList.add('catch-hit');
      playNote(210, 0.045, 'triangle', 0.055);
      playNote(698.46, 0.09, 'sine', 0.038, 0.03);
      spawnBurst(landX, landY, 12, [col.paper, '#fff4d6'], 3.2);
    }, 340);

    // 阶段 3：颜色缓缓印入海报纤维并消融
    setTimeout(() => {
      paper.classList.add('ink-absorb');
    }, 760);

    setTimeout(() => paper.remove(), 1320);
  }

  // 物理撕标动效 A+B=C：对应颜色的标签纸从海报表面浮现 → 卷起一角向斜上方撕离消散
  function peelTagPaperFromPoster(tagName) {
    const box = $('stagePosterBox');
    if (!box) return;
    const b = box.getBoundingClientRect();
    const col = getTagColor(tagName);
    const posX = b.left + b.width * (0.3 + Math.random() * 0.38);
    const posY = b.top + b.height * (0.28 + Math.random() * 0.36);
    const tilt = (Math.random() * 10 - 5).toFixed(1);

    const paper = document.createElement('div');
    paper.className = 'tag-paper-sticker peel-emerge';
    paper.style.setProperty('--paper-bg', col.paper);
    paper.style.setProperty('--paper-ink', col.ink);
    paper.style.setProperty('--paper-tilt', `${tilt}deg`);
    paper.style.left = `${posX}px`;
    paper.style.top = `${posY}px`;
    paper.innerHTML = `<span class="tp-hash">#</span><span class="tp-text">${esc(tagName)}</span>`;
    document.body.appendChild(paper);

    playNote(392, 0.06, 'sine', 0.028);

    setTimeout(() => {
      paper.classList.remove('peel-emerge');
      paper.classList.add('peel-off');
      playNote(310, 0.08, 'sawtooth', 0.022);
      playNote(220, 0.1, 'sine', 0.025, 0.05);
    }, 280);

    setTimeout(() => paper.remove(), 960);
  }

  function renderHeroCastAndTags(m) {
    const row = $('heroCastRow');
    if (!row || !m) return;
    const acts = Array.isArray(m.actresses) ? m.actresses.slice(0, 5) : [];
    const tags = Array.isArray(m.tags) ? m.tags.slice(0, 10) : [];
    row.innerHTML = `
      ${acts.map(a => {
        const av = resolveAvatarUrl(a.avatar);
        const init = (a.name || '?').slice(0, 1);
        return `
          <button class="cast-pill" data-aid="${a.id || ''}" data-aname="${esc(a.name)}" title="打开 ${esc(a.name)} 的缪斯画册">
            <span class="cast-pill-av">
              ${av ? `<img src="${esc(av)}" alt="" onerror="this.outerHTML='${esc(init)}'">` : esc(init)}
            </span>
            <span>${esc(a.name)}</span>
          </button>
        `;
      }).join('')}
      ${tags.map(t => {
        const col = getTagColor(t.name);
        return `
        <span class="hero-tag-wrap">
          <button class="hero-tag-pill tinted" data-tname="${esc(t.name)}" style="--tag-bg:${col.pillBg};--tag-bd:${col.pillBd};--tag-fg:${col.pillFg}" title="在标签星盘中探索「${esc(t.name)}」"># ${esc(t.name)}</button>
          <button class="hero-tag-rm" data-tid="${t.id}" data-tname="${esc(t.name)}" title="从海报撕下标签">×</button>
        </span>
      `;
      }).join('')}
      <button class="hero-tag-add-btn" id="heroAddTagBtn" title="给当前作品贴上新标签">+ 贴标签</button>
    `;
    row.querySelectorAll('.cast-pill').forEach(btn => {
      btn.onclick = () => openMuse(btn.dataset.aid ? Number(btn.dataset.aid) : null, btn.dataset.aname);
    });
    row.querySelectorAll('.hero-tag-pill').forEach(btn => {
      btn.onclick = () => openTags(btn.dataset.tname);
    });
    row.querySelectorAll('.hero-tag-rm').forEach(btn => {
      btn.onclick = async e => {
        e.stopPropagation();
        const tid = Number(btn.dataset.tid);
        const tname = btn.dataset.tname || '';
        try {
          const r = await fetch(`/api/movie/${m.id}/remove-tag`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tagId: tid })
          });
          const d = await r.json();
          if (d.code === 0) {
            m.tags = (m.tags || []).filter(x => Number(x.id) !== tid);
            peelTagPaperFromPoster(tname);
            renderHeroCastAndTags(m);
            toast(`已从海报撕下「${tname}」`);
          }
        } catch (_) {}
      };
    });
    const addBtn = $('heroAddTagBtn');
    if (addBtn) {
      addBtn.onclick = () => openInlineTagStamp(m, addBtn);
    }
  }

  function openInlineTagStamp(m, anchorBtn) {
    if (!anchorBtn || !m) return;
    const wrap = document.createElement('span');
    wrap.className = 'inline-tag-editor';
    wrap.innerHTML = `<input class="inline-tag-input" id="inlineTagInput" placeholder="输入标签回车…" maxlength="24"><button class="inline-tag-ok" id="inlineTagOk">贴上</button>`;
    anchorBtn.replaceWith(wrap);
    const inp = $('inlineTagInput');
    const ok = $('inlineTagOk');
    if (inp) inp.focus();

    const submit = async () => {
      const val = (inp ? inp.value : '').trim();
      if (!val) { renderHeroCastAndTags(m); return; }
      const fromRect = wrap.getBoundingClientRect();
      try {
        const r = await fetch(`/api/movie/${m.id}/add-tag`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tagName: val })
        });
        const d = await r.json();
        if (d.code === 0 && d.data) {
          m.tags = Array.isArray(m.tags) ? m.tags : [];
          if (!m.tags.some(t => Number(t.id) === Number(d.data.id))) m.tags.push(d.data);
          renderHeroCastAndTags(m);
          stickTagPaperToPoster(val, fromRect);
          toast(`# 已将「${val}」贴印至封面`);
        } else {
          toast(d.msg || '贴标签失败');
          renderHeroCastAndTags(m);
        }
      } catch (_) {
        toast('贴标签失败');
        renderHeroCastAndTags(m);
      }
    };

    if (ok) ok.onclick = submit;
    if (inp) {
      inp.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        if (e.key === 'Escape') { e.stopPropagation(); renderHeroCastAndTags(m); }
      };
    }
  }

  // ===== 相似推荐（A + B = C 零遮挡同位换轨：按钮 A 射出引力核 ✦ → 击中主角海报 B 激发引力波 → 底部胶片流换轨逐张弹入相似作品 C） =====
  function exitSimilarRail(silent = false) {
    state.similarMode = false;
    state.similarItems = [];
    state.similarSourceId = null;
    state.similarSourceTitle = '';
    const wrap = $('filmstripWrap');
    if (wrap) wrap.classList.remove('similar-active');
    const backBtn = $('stripBackBtn');
    if (backBtn) backBtn.style.display = 'none';
    const label = $('stripLabel');
    if (label) label.textContent = '滚轮 / 方向键 ← → / 点击下方封面切换主角，横竖版画框自动贴合原图';
    const simBtn = $('heroSimilarBtn');
    if (simBtn) {
      simBtn.classList.remove('liked');
      simBtn.textContent = '✦ 相似推荐';
    }
    renderFilmstrip();
    $('stripCounter').textContent = `${state.activeIdx + 1} / ${state.items.length}（库内共 ${state.total} 部）`;
    if (!silent) {
      playNote(392, 0.06, 'sine', 0.03);
      toast('已回到原片库胶片队列');
    }
  }

  async function triggerSimilarRail(m, btnEl) {
    if (!m) return;
    if (state.similarMode && state.similarSourceId === m.id) {
      exitSimilarRail(false);
      return;
    }

    // 并行开始拉取相似推荐数据，与物理飞行无缝重合
    const dataPromise = fetch(`/api/recommend/similar/${m.id}?limit=14`)
      .then(r => r.json())
      .then(d => (d.code === 0 && Array.isArray(d.data)) ? d.data : [])
      .catch(() => []);

    const box = $('stagePosterBox');
    if (btnEl) {
      btnEl.classList.remove('btn-fire-recoil');
      void btnEl.offsetWidth;
      btnEl.classList.add('btn-fire-recoil');
    }
    playNote(440, 0.07, 'triangle', 0.04);

    const deliverRail = async () => {
      const list = await dataPromise;
      if (!list.length) {
        toast('暂未匹配到同脉络相似作品');
        return;
      }
      if (state.continueMode) {
        state.continueMode = false;
        if ($('stripContinueBtn')) $('stripContinueBtn').classList.remove('active');
      }
      state.similarMode = true;
      state.similarItems = list;
      state.similarSourceId = m.id;
      state.similarSourceTitle = m.title || m.fileName || '';

      const wrap = $('filmstripWrap');
      if (wrap) wrap.classList.add('similar-active');
      const label = $('stripLabel');
      if (label) label.textContent = `✦ 同脉络引力轨 · 与《${state.similarSourceTitle}》相似（同人物 / 同标签 / 同系列）`;
      const backBtn = $('stripBackBtn');
      if (backBtn) backBtn.style.display = 'inline-flex';
      $('stripCounter').textContent = `相似推荐 ${list.length} 部`;

      const simBtn = $('heroSimilarBtn');
      if (simBtn) {
        simBtn.classList.add('liked');
        simBtn.textContent = '✦ 退出相似轨';
      }

      renderFilmstrip(true);
      playNote(659.25, 0.1, 'triangle', 0.045);
      playNote(880, 0.16, 'sine', 0.04, 0.06);
      toast(`✦ 已为你在下方轨道展开 ${list.length} 部同脉络作品`);
    };

    if (btnEl && box) {
      const a = btnEl.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + b.width / 2, b.top + b.height / 2, {
        dur: 0.32,
        glyph: '✦',
        color: '#ffe6a3',
        trailColor: '#e5c690',
        burstColors: ['#fff4d6', '#e5c690', '#9ecbff'],
        fontSize: 22,
        onHit: () => {
          box.classList.remove('sim-magnet-hit');
          void box.offsetWidth;
          box.classList.add('sim-magnet-hit');
          const r = box.getBoundingClientRect();
          const wave = document.createElement('div');
          wave.className = 'sim-sonar-wave';
          wave.style.left = `${r.left + r.width / 2}px`;
          wave.style.top = `${r.top + r.height / 2}px`;
          document.body.appendChild(wave);
          setTimeout(() => { wave.remove(); box.classList.remove('sim-magnet-hit'); }, 620);
          deliverRail();
        }
      });
    } else {
      deliverRail();
    }
  }

  // ===== 打分条物理交互：琴键音阶 + 粒子星火 + 海报落印 + 5星彩蛋 =====
  function bindRatingBar(movie) {
    const starsWrap = $('rateStars');
    const verdict = $('rateVerdict');
    if (!starsWrap) return;
    const starBtns = [...starsWrap.querySelectorAll('.rate-star')];
    let savedVal = Math.min(5, Math.max(0, Math.round(Number(movie.rating) || 0)));

    starBtns.forEach(btn => {
      const val = Number(btn.dataset.v);
      btn.addEventListener('mouseenter', () => {
        playNote(PENTATONIC[val - 1], 0.08, 'sine', 0.032);
        starBtns.forEach(b => {
          const bv = Number(b.dataset.v);
          b.classList.toggle('preview', bv <= val);
        });
        verdict.textContent = RATE_TEXT[val];
        verdict.classList.toggle('high', val >= 4);
      });

      btn.addEventListener('click', async e => {
        e.stopPropagation();
        savedVal = val;
        movie.rating = val;

        // 1. 星星逐颗弹跳 + 粒子炸裂
        const rect = btn.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        starBtns.forEach(b => {
          const bv = Number(b.dataset.v);
          b.classList.remove('preview', 'pop');
          b.classList.toggle('lit', bv <= val);
          if (bv <= val) {
            setTimeout(() => b.classList.add('pop'), (bv - 1) * 45);
          }
        });
        verdict.textContent = RATE_TEXT[val];
        verdict.classList.toggle('high', val >= 4);

        const burstCount = val === 5 ? 42 : 12 + val * 5;
        spawnBurst(cx, cy, burstCount, val === 5 ? ['#fff2c6', '#e5c690', '#f7b267', '#ffffff'] : ['#e5c690', '#f3efe7'], val === 5 ? 7.2 : 5);

        // 2. 右侧海报「啪」地落下一枚实体评定印章
        const box = $('stagePosterBox');
        const oldStamp = $('posterStamp');
        if (oldStamp) oldStamp.remove();
        box.insertAdjacentHTML('beforeend', renderStampHtml(val, true));
        box.classList.remove('catch-hit', 'gold-flash');
        void box.offsetWidth;
        box.classList.add('catch-hit');

        // 3. 5 星触发殿堂神作彩蛋：鎏金镜面扫光 + 柔和星尘 + 温暖和弦
        if (val === 5) {
          box.classList.add('gold-flash');
          spawnGoldenStardust(box.getBoundingClientRect());
          playFiveStarChord();
          toast('★ 已封为「殿堂神作」');
        } else {
          playNote(PENTATONIC[val - 1], 0.16, 'triangle', 0.055);
          playNote(PENTATONIC[Math.min(4, val)], 0.18, 'sine', 0.04, 0.07);
          toast(`已评定：${RATE_TEXT[val]}`);
        }

        // 4. 持久化写入真实 SQLite 数据库
        try {
          await fetch(`/api/movie/rating/${movie.id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rating: val })
          });
        } catch (_) {}
      });
    });

    starsWrap.addEventListener('mouseleave', () => {
      starBtns.forEach(b => b.classList.remove('preview'));
      verdict.textContent = savedVal ? RATE_TEXT[savedVal] : '点星评定';
      verdict.classList.toggle('high', savedVal >= 4);
    });
  }

  // ===== 收藏「帅气一投 · 稳稳入框」 =====
  async function triggerFavoriteWithArc(movie, btnEl) {
    const willLike = !movie.favorite;
    const box = $('stagePosterBox');

    if (willLike) {
      playSwishAndHit();
      launchHeartArc(btnEl, box, () => {
        const badge = $('posterFavBadge');
        if (badge) badge.classList.add('show');
        box.classList.remove('catch-hit');
        void box.offsetWidth;
        box.classList.add('catch-hit');
      });
    } else {
      playNote(330, 0.09, 'sine', 0.035);
      const badge = $('posterFavBadge');
      if (badge) badge.classList.remove('show');
    }

    try {
      const r = await fetch(`/api/movie/favorite/${movie.id}`, { method: 'POST' });
      const d = await r.json();
      if (d.code === 0) {
        movie.favorite = willLike ? 1 : 0;
        btnEl.classList.toggle('liked', !!movie.favorite);
        btnEl.textContent = movie.favorite ? '♥ 已收藏' : '♡ 收藏';
        toast(movie.favorite ? '♥ 已投入典藏' : '已取消收藏');
      }
    } catch (_) {}
  }

  // ===== 立即播放：A + B = C 因果联动动效（按钮 A 发射 → 命中海报 B 发生物理反应 → B 变身为播放器 C） =====
  const RITUAL_MODES = [
    { id: 'random',  label: '随机联动' },
    { id: 'inject',  label: '密钥注入' },
    { id: 'disc',    label: '光盘载入' },
    { id: 'shatter', label: '弹珠击活' }
  ];
  let ritualPref = localStorage.getItem('orika_stage_ritual') || 'random';
  if (!RITUAL_MODES.some(x => x.id === ritualPref)) ritualPref = 'random';
  let ritualBusy = false;

  function syncRitualBtn() {
    const btn = $('dockRitual');
    if (!btn) return;
    const found = RITUAL_MODES.find(x => x.id === ritualPref) || RITUAL_MODES[0];
    btn.textContent = `开播：${found.label}`;
  }

  function launchCinemaPlay(m, sourceEl) {
    if (ritualBusy) return;
    if (!isVideoType(m.type)) {
      window.location.href = 'library.html';
      return;
    }
    if (!m.filePath) {
      toast('缺少本地文件路径，请在原版工作台打开');
      return;
    }

    const layer = $('launchRitualLayer');
    const box = $('stagePosterBox');
    if (!layer || !box) { playMovie(m); return; }

    const pool = ['inject', 'disc', 'shatter'];
    const chosen = ritualPref === 'random'
      ? pool[Math.floor(Math.random() * pool.length)]
      : ritualPref;

    const btn = sourceEl || $('heroPlayBtn');
    const aRect = btn ? btn.getBoundingClientRect() : { left: window.innerWidth * 0.2, top: window.innerHeight * 0.62, width: 120, height: 48 };
    const bRect = box.getBoundingClientRect();
    const sx = aRect.left + aRect.width / 2;
    const sy = aRect.top + aRect.height / 2;
    const tx = bRect.left + bRect.width / 2;
    const ty = bRect.top + bRect.height / 2;
    const poster = getPosterUrl(m);
    const posterTag = poster
      ? `<img src="${esc(poster)}" alt="">`
      : `<div class="poster-fallback">${esc(m.title || m.fileName)}</div>`;

    ritualBusy = true;

    // A：按钮自身后坐发射反馈
    if (btn && btn.classList) {
      btn.classList.remove('btn-fire-recoil');
      void btn.offsetWidth;
      btn.classList.add('btn-fire-recoil');
    }
    playNote(392, 0.08, 'triangle', 0.045);
    playNote(523.25, 0.1, 'sine', 0.035, 0.05);

    const finish = () => {
      box.classList.remove('play-energized', 'catch-hit');
      layer.className = 'launch-ritual-layer';
      layer.innerHTML = '';
      ritualBusy = false;
    };

    // 联动 1：能量密钥注入（按钮射出 ▶ 光核 → 撞进海报通电点亮 → 海报原地变形展开为播放器 C）
    if (chosen === 'inject') {
      launchProjectile(sx, sy, tx, ty, {
        dur: 0.34,
        glyph: '▶',
        color: '#ffe6a3',
        trailColor: '#e5c690',
        burstColors: ['#fff4d6', '#e5c690', '#f7b267'],
        fontSize: 22,
        onHit: () => {
          playNote(659.25, 0.12, 'triangle', 0.06);
          playNote(880, 0.22, 'sine', 0.05, 0.06);
          box.classList.add('play-energized', 'catch-hit');

          const r = box.getBoundingClientRect();
          layer.className = 'launch-ritual-layer active';
          layer.innerHTML = `
            <div class="causal-backdrop" id="cBg"></div>
            <div class="causal-ripple" style="left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;"></div>
            <div class="causal-morph-card hit-pulse" id="cCard" style="left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;">${posterTag}</div>
          `;
          requestAnimationFrame(() => {
            const bg = $('cBg'); if (bg) bg.classList.add('dim');
          });
          setTimeout(() => {
            playMovie(m);
            const card = $('cCard');
            if (card) { card.classList.remove('hit-pulse'); card.classList.add('to-screen'); }
          }, 150);
          setTimeout(() => {
            const card = $('cCard'); if (card) card.classList.add('fade-into-video');
          }, 520);
          setTimeout(finish, 820);
        }
      });
      return;
    }

    // 联动 2：光盘抽出载入（按钮射出 ◉ 牵引核 → 击中海报右缘滑出旋转光盘 → 光盘展开为播放器 C）
    if (chosen === 'disc') {
      const edgeX = bRect.right - 22;
      launchProjectile(sx, sy, edgeX, ty, {
        dur: 0.34,
        glyph: '◉',
        color: '#f7e4b2',
        trailColor: '#d9b574',
        burstColors: ['#fff4d6', '#e5c690', '#9ab8d9'],
        fontSize: 20,
        onHit: () => {
          playNote(310, 0.08, 'sawtooth', 0.035);
          playNote(620, 0.18, 'triangle', 0.05, 0.06);
          box.classList.add('catch-hit');

          const r = box.getBoundingClientRect();
          const discSize = Math.min(r.width, r.height) * 0.86;
          const startL = r.left + (r.width - discSize) / 2;
          const startT = r.top + (r.height - discSize) / 2;
          const slideL = Math.min(window.innerWidth - discSize - 24, r.right - discSize * 0.38);

          layer.className = 'launch-ritual-layer active';
          layer.innerHTML = `
            <div class="causal-backdrop" id="cBg"></div>
            <div class="causal-disc spinning" id="cDisc" style="left:${startL}px;top:${startT}px;width:${discSize}px;height:${discSize}px;">${posterTag}</div>
          `;
          requestAnimationFrame(() => {
            const bg = $('cBg'); if (bg) bg.classList.add('dim');
            const disc = $('cDisc');
            if (disc) disc.style.left = `${slideL}px`;
          });
          setTimeout(() => {
            playMovie(m);
            playNote(784, 0.22, 'sine', 0.045);
            const disc = $('cDisc');
            if (disc) { disc.classList.remove('spinning'); disc.classList.add('to-screen'); }
          }, 260);
          setTimeout(() => {
            const disc = $('cDisc'); if (disc) disc.classList.add('fade-into-video');
          }, 640);
          setTimeout(finish, 920);
        }
      });
      return;
    }

    // 联动 3：弹珠击活静帧（按钮蓄力发射高能弹珠 ◆ → 砸中海报炸出放射裂纹激活封面 → 撑开为播放器 C）
    launchProjectile(sx, sy, tx, ty, {
      dur: 0.32,
      arcHeight: Math.max(135, Math.abs(tx - sx) * 0.34),
      glyph: '◆',
      color: '#ffd98a',
      trailColor: '#f0a25e',
      burstColors: ['#fff4d6', '#f7b267', '#e06d78'],
      fontSize: 22,
      onHit: () => {
        playNote(170, 0.06, 'square', 0.055);
        playNote(880, 0.14, 'triangle', 0.06, 0.03);
        box.classList.add('play-energized', 'catch-hit');

        const r = box.getBoundingClientRect();
        layer.className = 'launch-ritual-layer active';
        layer.innerHTML = `
          <div class="causal-backdrop" id="cBg"></div>
          <div class="causal-shatter-ring" style="left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;"></div>
          <div class="causal-morph-card hit-pulse" id="cCard" style="left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;">${posterTag}</div>
        `;
        requestAnimationFrame(() => {
          const bg = $('cBg'); if (bg) bg.classList.add('dim');
        });
        setTimeout(() => {
          playMovie(m);
          const card = $('cCard');
          if (card) { card.classList.remove('hit-pulse'); card.classList.add('to-screen'); }
        }, 160);
        setTimeout(() => {
          const card = $('cCard'); if (card) card.classList.add('fade-into-video');
        }, 520);
        setTimeout(finish, 820);
      }
    });
  }

  // ===== 底部胶片流（支持原片库队列 & 相似推荐引力轨同位切换） =====
  function getContinueItems() {
    return state.items.filter(m => (state.progressMap[m.id] || 0) > 0);
  }

  function exitSmartRail(silent = false) {
    state.smartRailMode = '';
    state.smartRailItems = [];
    if ($('stripGuessBtn')) $('stripGuessBtn').classList.remove('active');
    if ($('stripHotBtn')) $('stripHotBtn').classList.remove('active');
    if (!state.similarMode && !state.continueMode) {
      if ($('stripBackBtn')) $('stripBackBtn').style.display = 'none';
      $('stripLabel').textContent = '滚轮 / 方向键 ← → / 点击下方封面切换主角，横竖版画框自动贴合原图';
      $('stripCounter').textContent = `${state.activeIdx + 1} / ${state.items.length}（库内共 ${state.total} 部）`;
      if (!silent) renderFilmstrip();
    }
  }

  async function triggerSmartRail(kind) {
    if (state.smartRailMode === kind) {
      exitSmartRail(false);
      return;
    }
    if (state.similarMode) exitSimilarRail(true);
    if (state.continueMode) toggleContinueRail(true);
    const url = kind === 'guess' ? '/api/recommend/guess?limit=24' : '/api/recommend/hot?limit=24';
    const label = kind === 'guess' ? '✦ 猜你喜欢 · 智能口味推荐轨' : '🔥 热门榜 · 全库热度精选轨';
    try {
      const r = await fetch(url);
      const d = await r.json();
      const list = (d.code === 0 && Array.isArray(d.data)) ? d.data : (d.data && Array.isArray(d.data.items) ? d.data.items : []);
      if (!list.length) { toast('该推荐轨暂无数据'); return; }
      state.smartRailMode = kind;
      state.smartRailItems = list;
      if ($('stripGuessBtn')) $('stripGuessBtn').classList.toggle('active', kind === 'guess');
      if ($('stripHotBtn')) $('stripHotBtn').classList.toggle('active', kind === 'hot');
      if ($('stripBackBtn')) $('stripBackBtn').style.display = 'inline-flex';
      $('stripLabel').textContent = `${label}（共 ${list.length} 部）`;
      $('stripCounter').textContent = `${kind === 'guess' ? '猜你喜欢' : '热门榜'} ${list.length} 部`;
      playNote(kind === 'guess' ? 659.25 : 587.33, 0.09, 'triangle', 0.04);
      renderFilmstrip(true);
    } catch (_) { toast('加载推荐轨道失败'); }
  }

  function toggleContinueRail(forceOff = false) {
    const btn = $('stripContinueBtn');
    if (forceOff || state.continueMode) {
      state.continueMode = false;
      if (btn) btn.classList.remove('active');
      if (!state.similarMode && !state.smartRailMode) {
        $('stripLabel').textContent = '滚轮 / 方向键 ← → / 点击下方封面切换主角，横竖版画框自动贴合原图';
        $('stripCounter').textContent = `${state.activeIdx + 1} / ${state.items.length}（库内共 ${state.total} 部）`;
      }
      renderFilmstrip();
      return;
    }
    const list = getContinueItems();
    if (!list.length) {
      toast('当前列表暂无有播放进度的续播作品');
      return;
    }
    if (state.similarMode) exitSimilarRail(true);
    if (state.smartRailMode) exitSmartRail(true);
    state.continueMode = true;
    if (btn) btn.classList.add('active');
    $('stripLabel').textContent = `⏱ 续播队列 · 仅显示有观看进度的作品（共 ${list.length} 部）`;
    $('stripCounter').textContent = `续播 ${list.length} 部`;
    playNote(587.33, 0.08, 'triangle', 0.038);
    renderFilmstrip(true);
  }

  function getActiveRailSource() {
    if (state.similarMode) return state.similarItems;
    if (state.smartRailMode) return state.smartRailItems;
    if (state.continueMode) return getContinueItems();
    return state.items;
  }

  function shuffleRandomHero() {
    const pool = getActiveRailSource();
    if (pool.length <= 1) {
      toast('当前队列作品不足，无法随机切换');
      return;
    }
    const cur = state.items[state.activeIdx];
    let pick = pool[Math.floor(Math.random() * pool.length)];
    let guard = 0;
    while (cur && pick.id === cur.id && guard < 8) {
      pick = pool[Math.floor(Math.random() * pool.length)];
      guard++;
    }
    const box = $('stagePosterBox');
    if (box) {
      box.classList.remove('poster-shuffle-flip');
      void box.offsetWidth;
      box.classList.add('poster-shuffle-flip');
      setTimeout(() => box.classList.remove('poster-shuffle-flip'), 540);
    }
    playNote(440, 0.06, 'sine', 0.03);
    playNote(659.25, 0.1, 'triangle', 0.04, 0.06);
    const existIdx = state.items.findIndex(x => x.id === pick.id);
    if (existIdx >= 0) {
      state.activeIdx = existIdx;
    } else {
      state.items.unshift(pick);
      state.activeIdx = 0;
    }
    renderHero();
    renderFilmstrip();
    toast(`↻ 随机切至：《${pick.title || pick.fileName}》`);
  }

  function toggleZenMode(forceOff = false) {
    state.zenMode = forceOff ? false : !state.zenMode;
    document.body.classList.toggle('zen-mode', state.zenMode);
    const btn = $('zenBtn');
    if (btn) btn.classList.toggle('active', state.zenMode);
    playNote(state.zenMode ? 330 : 523.25, 0.08, 'sine', 0.03);
    if (state.zenMode) toast('已进入纯净关灯模式（按 Z 或 Esc 恢复）');
  }

  function renderFilmstrip(animateDeal = false) {
    const strip = $('filmstrip');
    const source = getActiveRailSource();
    if (!source.length) { strip.innerHTML = ''; return; }
    const activeMovie = state.items[state.activeIdx];
    const isSubRail = state.similarMode || state.continueMode || !!state.smartRailMode;
    strip.innerHTML = source.map((m, i) => {
      const pct = state.progressMap[m.id] || 0;
      const isAct = isSubRail
        ? (activeMovie && activeMovie.id === m.id)
        : (i === state.activeIdx);
      const dealStyle = animateDeal ? ` style="animation-delay:${Math.min(i * 42, 420)}ms"` : '';
      return `
        <div class="strip-item ${isAct ? 'active' : ''} ${animateDeal ? 'strip-deal-in' : ''}" data-i="${i}"${dealStyle}>
          ${renderPosterImg(m, 'loading="lazy" decoding="async"')}
          <div class="strip-title">${esc(m.title || m.fileName)}</div>
          ${pct > 0 ? `<div class="strip-prog"><i style="width:${pct}%"></i></div>` : ''}
        </div>
      `;
    }).join('');
    bindAutoOrient(strip, '.strip-item');
    if (animateDeal) strip.scrollLeft = 0;
  }

  $('filmstrip').addEventListener('click', e => {
    const item = e.target.closest('.strip-item');
    if (!item) return;
    const idx = Number(item.dataset.i);
    if (state.similarMode || state.continueMode || state.smartRailMode) {
      const list = getActiveRailSource();
      const chosen = list[idx];
      if (!chosen) return;
      const existIdx = state.items.findIndex(x => x.id === chosen.id);
      if (existIdx >= 0) state.activeIdx = existIdx;
      else { state.items.unshift(chosen); state.activeIdx = 0; }
      playNote(523.25, 0.06, 'sine', 0.03);
      renderHero();
      $('filmstrip').querySelectorAll('.strip-item').forEach((el, k) => el.classList.toggle('active', k === idx));
      return;
    }
    selectIndex(idx);
  });

  if ($('stripOnlineBtn')) $('stripOnlineBtn').onclick = () => {
    if (PRIVATE_TYPES.has(state.type)) {
      state.type = 'all';
      document.querySelectorAll('#typeBar .type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === 'all'));
    }
    state.onlineStageMode = !state.onlineStageMode;
    if (state.similarMode) exitSimilarRail(true);
    if (state.smartRailMode) exitSmartRail(true);
    if (state.continueMode) toggleContinueRail(true);
    playNote(state.onlineStageMode ? 659.25 : 440, 0.08, 'triangle', 0.04);
    toast(state.onlineStageMode ? '▶ 已切换主舞台在线直看模式' : '已切回本地片库主舞台');
    loadLibrary(false);
  };
  if ($('stripBackBtn')) $('stripBackBtn').onclick = () => { exitSimilarRail(false); exitSmartRail(false); };
  if ($('stripContinueBtn')) $('stripContinueBtn').onclick = () => toggleContinueRail(false);
  if ($('stripGuessBtn')) $('stripGuessBtn').onclick = () => triggerSmartRail('guess');
  if ($('stripHotBtn')) $('stripHotBtn').onclick = () => triggerSmartRail('hot');
  if ($('stripShuffleBtn')) $('stripShuffleBtn').onclick = shuffleRandomHero;

  function selectIndex(i) {
    if (!state.items.length) return;
    const next = (i + state.items.length) % state.items.length;
    if (next === state.activeIdx) return;
    state.activeIdx = next;
    playNote(360 + (next % 5) * 28, 0.045, 'sine', 0.022);
    renderHero();

    const strip = $('filmstrip');
    strip.querySelectorAll('.strip-item').forEach((el, idx) => {
      const on = idx === state.activeIdx;
      el.classList.toggle('active', on);
      if (on) el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    });
  }

  // ===== 3D 视差柔和微倾 =====
  const card3d = $('stagePosterBox');
  card3d.addEventListener('mousemove', e => {
    const r = card3d.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    card3d.style.transform = `rotateX(${(0.5 - py) * 10}deg) rotateY(${(px - 0.5) * 12}deg) scale(1.015)`;
    const g = $('cardGlare');
    if (g) g.style.background = `radial-gradient(circle at ${px * 100}% ${py * 100}%, rgba(255,248,232,0.26), transparent 60%)`;
  });
  card3d.addEventListener('mouseleave', () => {
    card3d.style.transform = 'rotateX(0deg) rotateY(0deg) scale(1)';
  });
  let posterClickTimer = null;
  card3d.addEventListener('click', () => {
    clearTimeout(posterClickTimer);
    posterClickTimer = setTimeout(() => {
      const m = state.items[state.activeIdx];
      if (m) launchCinemaPlay(m);
    }, 210);
  });
  card3d.addEventListener('dblclick', e => {
    e.stopPropagation();
    clearTimeout(posterClickTimer);
    const m = state.items[state.activeIdx];
    if (m && window.ORIKA_EXTRAS) window.ORIKA_EXTRAS.openLightbox(m);
  });

  // ===== 全库海报墙（v10 聚光灯画廊：悬停聚焦、宽图占两列、浮层快捷开播） =====
  function getFilteredWallItems() {
    const q = (state.wallQuery || '').trim().toLowerCase();
    const minR = Number(state.wallMinRate || 0);
    return state.items.filter(m => {
      if (minR > 0 && (Number(m.rating) || 0) < minR) return false;
      if (q) {
        const hay = `${m.title || ''} ${m.fileName || ''} ${m.avid || ''} ${m.producer || ''} ${m.serial || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function updateBatchBar() {
    const bar = $('wallBatchBar');
    if (!bar) return;
    bar.classList.toggle('show', state.wallBatchMode);
    const cnt = $('wallBatchCount');
    if (cnt) cnt.textContent = `已选 ${state.wallSelectedIds.size} 部`;
  }

  const ALL_SERIES_TYPES = 'jav,anime,cartoon,film,comic,novel';
  const seriesCoverCache = new Map();

  async function hydrateSeriesCovers(seriesList, grid) {
    const byId = new Map(state.items.map(m => [Number(m.id), m]));
    const pending = [];
    seriesList.slice(0, 36).forEach((s, idx) => {
      const cid = Number(s.coverId);
      if (!cid) return;
      if (seriesCoverCache.has(cid)) return;
      const local = byId.get(cid);
      if (local) {
        const u = getPosterUrl(local);
        if (u) { seriesCoverCache.set(cid, u); return; }
      }
      pending.push({ cid, idx });
    });
    for (let i = 0; i < pending.length; i += 6) {
      const batch = pending.slice(i, i + 6);
      await Promise.all(batch.map(async ({ cid }) => {
        try {
          const r = await fetch(`/api/movie/${cid}`).then(x => x.json());
          if (r && r.code === 0 && r.data) {
            const u = getPosterUrl(r.data);
            if (u) {
              seriesCoverCache.set(cid, u);
              const card = grid.querySelector(`.series-stack-card[data-cid="${cid}"]`);
              if (card) {
                const slot = card.querySelector('.series-cover-slot');
                if (slot) {
                  slot.innerHTML = `<img src="${esc(u)}" loading="lazy" decoding="async">`;
                  bindAutoOrient(card.parentElement, `.series-stack-card[data-cid="${cid}"]`);
                }
              }
            }
          }
        } catch (_) {}
      }));
    }
  }

  async function toggleWallSeriesMode() {
    state.wallSeriesMode = !state.wallSeriesMode;
    state.wallActiveSerial = '';
    state.wallSeriesItems = [];
    if ($('wallSeriesBtn')) $('wallSeriesBtn').classList.toggle('active', state.wallSeriesMode);
    if (state.wallSeriesMode) {
      try {
        const typesParam = state.type === 'all' ? ALL_SERIES_TYPES : state.type;
        const r = await fetch(`/api/movie/series?types=${encodeURIComponent(typesParam)}`);
        const d = await r.json();
        state.wallSeriesList = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];
      } catch (_) { state.wallSeriesList = []; }
    }
    renderWall();
  }

  function renderWall() {
    const grid = $('wallGrid');
    grid.classList.add('spotlight-gallery');

    if (state.wallSeriesMode && !state.wallActiveSerial) {
      const q = (state.wallQuery || '').trim().toLowerCase();
      const filteredSeries = q ? state.wallSeriesList.filter(s => String(s.serial || '').toLowerCase().includes(q)) : state.wallSeriesList;
      $('wallCount').textContent = `系列合集 · 共 ${filteredSeries.length} 个系列`;
      $('wallMoreBtn').style.display = 'none';
      if (!filteredSeries.length) {
        grid.innerHTML = '<div class="studio-empty" style="grid-column:1/-1">当前分类下暂无归档系列，可切换「全部」浏览全库系列合集。</div>';
        return;
      }
      const byId = new Map(state.items.map(m => [Number(m.id), m]));
      grid.innerHTML = filteredSeries.slice(0, 60).map((s, idx) => {
        const cid = Number(s.coverId || 0);
        const cached = seriesCoverCache.get(cid) || (byId.get(cid) ? getPosterUrl(byId.get(cid)) : '');
        if (cached) seriesCoverCache.set(cid, cached);
        return `
          <div class="wall-card series-stack-card" data-serial="${esc(s.serial)}" data-cid="${cid}" data-sidx="${idx}" style="animation-delay:${Math.min(idx * 24, 360)}ms">
            <div class="series-deck-back b2"></div>
            <div class="series-deck-back b1"></div>
            <div class="wall-poster">
              <div class="series-cover-slot">${cached ? `<img src="${esc(cached)}" loading="lazy" decoding="async">` : `<div class="poster-fallback">${esc(s.serial)}</div>`}</div>
              <span class="wall-rate-pill">${s.count} 部合集</span>
              <div class="wall-hover-hud"><span></span><span class="wall-enter-chip">展开系列 →</span></div>
            </div>
            <div class="wall-name">${esc(s.serial)}</div>
            <div class="wall-meta">同系列归档 · ${s.count} 部作品</div>
          </div>
        `;
      }).join('');
      bindAutoOrient(grid, '.wall-card');
      hydrateSeriesCovers(filteredSeries, grid);
      return;
    }

    const list = (state.wallSeriesMode && state.wallActiveSerial) ? state.wallSeriesItems : getFilteredWallItems();
    if (state.wallSeriesMode && state.wallActiveSerial) {
      $('wallCount').innerHTML = `<button class="wall-tool-btn" id="wallSeriesBackBtn" style="margin-right:10px;height:30px;padding:0 10px;">← 返回系列</button>${esc(state.wallActiveSerial)} · ${list.length} 部`;
      if ($('wallSeriesBackBtn')) $('wallSeriesBackBtn').onclick = () => { state.wallActiveSerial = ''; renderWall(); };
    } else {
      $('wallCount').textContent = `${typeText(state.type)} · 显示 ${list.length} / 共 ${state.total} 部`;
    }

    grid.innerHTML = list.map((m, i) => {
      const pct = state.progressMap[m.id] || 0;
      const dur = formatDuration(m.duration);
      const r = Math.round(Number(m.rating) || 0);
      const meta = [typeText(m.type), m.avid || '', dur].filter(Boolean).join(' · ');
      const selected = state.wallBatchMode && state.wallSelectedIds.has(m.id);
      return `
        <div class="wall-card ${selected ? 'batch-selected' : ''}" data-mid="${m.id}" data-i="${i}">
          <div class="wall-poster">
            ${renderPosterImg(m, 'loading="lazy" decoding="async"')}
            ${state.wallBatchMode ? `<span class="wall-batch-check ${selected ? 'checked' : ''}">${selected ? '✓' : ''}</span>` : ''}
            ${r > 0 ? `<span class="wall-rate-pill">★ ${r}</span>` : ''}
            <div class="wall-hover-hud">
              ${isVideoType(m.type) ? `<button class="wall-quick-play" data-play-mid="${m.id}" title="立即播放">▶</button>` : '<span></span>'}
              <span class="wall-enter-chip">${state.wallBatchMode ? (selected ? '已选中' : '点击选中') : '进舞台 →'}</span>
            </div>
            ${pct > 0 ? `<div class="strip-prog"><i style="width:${pct}%"></i></div>` : ''}
          </div>
          <div class="wall-name">${esc(m.title || m.fileName)}</div>
          <div class="wall-meta">${esc(meta)}</div>
        </div>
      `;
    }).join('');
    bindAutoOrient(grid, '.wall-card');
    $('wallMoreBtn').style.display = (!state.wallSeriesMode && state.items.length < state.total) ? 'inline-flex' : 'none';
    updateBatchBar();
  }

  $('wallGrid').addEventListener('click', async e => {
    const seriesCard = e.target.closest('.series-stack-card');
    if (seriesCard) {
      const serial = seriesCard.dataset.serial;
      try {
        const typesParam = state.type === 'all' ? ALL_SERIES_TYPES : state.type;
        const r = await fetch(`/api/movie/series/items?serial=${encodeURIComponent(serial)}&types=${encodeURIComponent(typesParam)}`);
        const d = await r.json();
        state.wallActiveSerial = serial;
        state.wallSeriesItems = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];
        playNote(587.33, 0.08, 'triangle', 0.035);
        renderWall();
      } catch (_) { toast('加载系列作品失败'); }
      return;
    }
    const playBtn = e.target.closest('.wall-quick-play');
    if (playBtn && !state.wallBatchMode) {
      e.stopPropagation();
      const midRaw = playBtn.dataset.playMid;
      const pool = state.wallSeriesMode ? state.wallSeriesItems : state.items;
      const m = pool.find(x => String(x.id) === String(midRaw));
      if (m) {
        if (m._isOnline) { launchOnlineItem(m); return; }
        const existIdx = state.items.findIndex(x => String(x.id) === String(m.id));
        if (existIdx >= 0) state.activeIdx = existIdx;
        else { state.items.unshift(m); state.activeIdx = 0; }
        playMovie(m);
      }
      return;
    }
    const card = e.target.closest('.wall-card');
    if (!card) return;
    const midRaw = card.dataset.mid;
    const midNum = Number(midRaw);
    if (state.wallBatchMode) {
      if (state.wallSelectedIds.has(midNum)) state.wallSelectedIds.delete(midNum);
      else state.wallSelectedIds.add(midNum);
      playNote(state.wallSelectedIds.has(midNum) ? 587.33 : 392, 0.05, 'sine', 0.025);
      renderWall();
      return;
    }
    const pool = state.wallSeriesMode ? state.wallSeriesItems : state.items;
    const m = pool.find(x => String(x.id) === String(midRaw));
    if (!m) return;
    const existIdx = state.items.findIndex(x => String(x.id) === String(m.id));
    if (existIdx >= 0) state.activeIdx = existIdx;
    else { state.items.unshift(m); state.activeIdx = 0; }
    switchMode('theater');
    renderHero();
    renderFilmstrip();
  });

  function openMuse(id = null, name = '') {
    switchMode('muse', { skipMuseRender: true });
    if (window.ORIKA_MODULES && window.ORIKA_MODULES.renderMuses) {
      window.ORIKA_MODULES.renderMuses(id, name);
    }
  }

  function openTags(tagName = '') {
    switchMode('tags', { skipTagRender: true });
    if (window.ORIKA_MODULES && window.ORIKA_MODULES.renderTags) {
      window.ORIKA_MODULES.renderTags(tagName);
    }
  }

  function switchMode(mode, opts = {}) {
    state.mode = mode;
    const isTheater = mode === 'theater';
    const isWall = mode === 'wall';
    const isPl = mode === 'playlist';
    const isMuse = mode === 'muse';
    const isTags = mode === 'tags';
    const isOnline = mode === 'online';
    const isRadar = mode === 'radar';
    const isStats = mode === 'stats';
    const isConsole = mode === 'console';
    $('theaterView').classList.toggle('hidden', !isTheater);
    $('wallView').classList.toggle('active', isWall);
    if ($('playlistView')) $('playlistView').classList.toggle('active', isPl);
    if ($('museView')) $('museView').classList.toggle('active', isMuse);
    if ($('tagView')) $('tagView').classList.toggle('active', isTags);
    if ($('onlineView')) $('onlineView').classList.toggle('active', isOnline);
    if ($('radarView')) $('radarView').classList.toggle('active', isRadar);
    if ($('statsView')) $('statsView').classList.toggle('active', isStats);
    if ($('consoleView')) $('consoleView').classList.toggle('active', isConsole);
    $('dockTheater').classList.toggle('active', isTheater);
    $('dockWall').classList.toggle('active', isWall);
    if ($('dockPlaylist')) $('dockPlaylist').classList.toggle('active', isPl);
    if ($('dockMuse')) $('dockMuse').classList.toggle('active', isMuse);
    if ($('dockTags')) $('dockTags').classList.toggle('active', isTags);
    if ($('dockOnline')) $('dockOnline').classList.toggle('active', isOnline);
    if ($('dockRadar')) $('dockRadar').classList.toggle('active', isRadar);
    if ($('dockStats')) $('dockStats').classList.toggle('active', isStats);
    if ($('dockConsole')) $('dockConsole').classList.toggle('active', isConsole);
    if (isWall) renderWall();
    if (isPl && window.ORIKA_MODULES) window.ORIKA_MODULES.renderPlaylists();
    if (isMuse && !opts.skipMuseRender && window.ORIKA_MODULES) window.ORIKA_MODULES.renderMuses();
    if (isTags && !opts.skipTagRender && window.ORIKA_MODULES) window.ORIKA_MODULES.renderTags();
    if (isOnline && window.ORIKA_ONLINE) window.ORIKA_ONLINE.renderOnline();
    if (isRadar && window.ORIKA_STUDIO) window.ORIKA_STUDIO.renderRadar();
    if (isStats && window.ORIKA_MODULES) window.ORIKA_MODULES.renderStats();
    if (isConsole && window.ORIKA_STUDIO) window.ORIKA_STUDIO.renderConsole();
  }

  // ===== 播放器与其余动作 =====
  async function playMovie(m) {
    const video = $('stageVideo');
    $('playerTitle').textContent = m.title || m.fileName;
    video.src = `/api/movie/stream?path=${encodeURIComponent(m.filePath)}`;
    video.playbackRate = state.playbackRate || 1;
    if ($('playerSpeedBtn')) $('playerSpeedBtn').textContent = `${video.playbackRate.toFixed(video.playbackRate % 1 === 0 ? 1 : 2)}x`;
    $('playerOverlay').classList.add('open');

    fetch(`/api/movie/play/${m.id}`, { method: 'POST' }).catch(() => {});
    try {
      const pr = await fetch(`/api/movie/progress/${m.id}`);
      const pd = await pr.json();
      if (pd.code === 0 && pd.data && pd.data.position > 5) {
        video.addEventListener('loadedmetadata', () => {
          if (pd.data.position < video.duration - 10) video.currentTime = pd.data.position;
        }, { once: true });
      }
    } catch (_) {}

    video.play().catch(() => {});
    clearInterval(video._timer);
    video._movieId = m.id;
    video._timer = setInterval(() => saveProgress(video), 6000);
  }

  function saveProgress(video) {
    if (!video._movieId || !video.duration || video.paused) return;
    const pos = Math.floor(video.currentTime);
    const dur = Math.floor(video.duration);
    if (dur <= 0) return;
    state.progressMap[video._movieId] = Math.min(100, Math.round((pos / dur) * 100));
    fetch(`/api/movie/progress/${video._movieId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ position: pos, duration: dur })
    }).catch(() => {});
  }

  function closePlayer() {
    const video = $('stageVideo');
    saveProgress(video);
    clearInterval(video._timer);
    video.pause();
    video.removeAttribute('src');
    video.load();
    $('playerOverlay').classList.remove('open');
    renderHero();
  }

  // PotPlayer 外放：A 发射外放束 ↗ → 命中海报 B → 海报实体分身带双层声波环向右上方屏幕外加速弹射出屏！
  async function openExternalPlayer(m, btnEl) {
    const box = $('stagePosterBox');
    if (btnEl && box) {
      const a = btnEl.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      btnEl.classList.remove('btn-fire-recoil');
      void btnEl.offsetWidth;
      btnEl.classList.add('btn-fire-recoil');
      playNote(440, 0.08, 'triangle', 0.045);

      launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + b.width / 2, b.top + b.height / 2, {
        dur: 0.28,
        glyph: '↗',
        color: '#9ecbff',
        trailColor: '#76a9e8',
        burstColors: ['#9ecbff', '#e5c690', '#ffffff'],
        fontSize: 24,
        onHit: () => {
          const r = box.getBoundingClientRect();
          const poster = getPosterUrl(m);
          const flyer = document.createElement('div');
          flyer.className = 'pot-eject-flyer';
          flyer.style.left = `${r.left}px`;
          flyer.style.top = `${r.top}px`;
          flyer.style.width = `${r.width}px`;
          flyer.style.height = `${r.height}px`;
          flyer.innerHTML = `${poster ? `<img src="${esc(poster)}" alt="">` : ''}<span class="pot-eject-badge">↗ POTPLAYER</span>`;
          document.body.appendChild(flyer);

          const wave = document.createElement('div');
          wave.className = 'pot-sonar-wave';
          wave.style.left = `${r.left + r.width / 2}px`;
          wave.style.top = `${r.top + r.height / 2}px`;
          document.body.appendChild(wave);

          box.classList.add('pot-slot-ghost');
          playNote(587.33, 0.1, 'triangle', 0.055);
          playNote(880, 0.2, 'sine', 0.05, 0.06);

          requestAnimationFrame(() => {
            requestAnimationFrame(() => flyer.classList.add('launch-out'));
          });
          setTimeout(() => {
            flyer.remove();
            wave.remove();
            box.classList.remove('pot-slot-ghost');
          }, 680);
        }
      });
    }
    try {
      const r = await fetch(`/api/movie/open-player/${m.id}`, { method: 'POST' });
      const d = await r.json();
      toast(d.code === 0 ? '片源已弹射至 PotPlayer 播放' : (d.msg || '唤起失败'));
    } catch (_) { toast('唤起播放器失败'); }
  }

  // 打开目录：A 发射定位标 ⌘ → B 海报像档案袋微微翻开一角 → 打开本地目录
  async function openFolder(m, btnEl) {
    const box = $('stagePosterBox');
    if (btnEl && box) {
      const a = btnEl.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      playNote(392, 0.07, 'sine', 0.035);
      launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + b.width / 2, b.top + b.height / 2, {
        dur: 0.3,
        glyph: '⌘',
        color: '#e5c690',
        trailColor: '#c9a66b',
        burstColors: ['#e5c690', '#fff4d6'],
        fontSize: 18,
        onHit: () => {
          box.classList.remove('folder-peek');
          void box.offsetWidth;
          box.classList.add('folder-peek');
          playNote(587.33, 0.12, 'triangle', 0.04);
        }
      });
    }
    try {
      const r = await fetch(`/api/movie/open-folder/${m.id}`, { method: 'POST' });
      const d = await r.json();
      toast(d.code === 0 ? '已定位并打开本地目录' : (d.msg || '打开失败'));
    } catch (_) { toast('打开目录失败'); }
  }

  // ===== 标为已看：电影票打孔「咔嗒」+ 金色纸屑反馈 =====
  async function toggleWatched(m, btnEl) {
    try {
      const r = await fetch(`/api/movie/watched/${m.id}`, { method: 'POST' });
      const d = await r.json();
      if (d.code === 0) {
        m.watched = m.watched ? 0 : 1;
        if (m.watched) {
          playNote(190, 0.04, 'square', 0.045);
          playNote(880, 0.11, 'triangle', 0.05, 0.045);
          if (btnEl) {
            const rect = btnEl.getBoundingClientRect();
            spawnBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 22, ['#e5c690', '#fff4d6', '#9cd4a5'], 5.2);
          }
          const box = $('stagePosterBox');
          if (box) {
            box.classList.remove('catch-hit');
            void box.offsetWidth;
            box.classList.add('catch-hit');
          }
          toast('🎫 检票打孔 · 已标记为已看');
        } else {
          playNote(320, 0.08, 'sine', 0.03);
          toast('已恢复为未看');
        }
      }
    } catch (_) {}
  }

  // ===== v5/v15 模块桥接接口（供 stage-play.js、stage-modules.js 与 stage-extras.js 调用） =====
  window.ORIKA_STAGE = {
    getType: () => state.type,
    getItems: () => state.items,
    getCurrentMovie: () => state.items[state.activeIdx] || null,
    isPrivacyLocked: () => privacyLock.locked,
    refreshHero: () => renderHero(),
    reloadLibrary: () => loadLibrary(false),
    switchMode,
    stepHero: delta => selectIndex(state.activeIdx + delta),
    getPosterUrl,
    getPosterCandidates,
    renderPosterImg,
    bindAutoOrient,
    launchProjectile,
    openMuse,
    openTags,
    esc,
    toast,
    playNote,
    spawnBurst,
    openSearchWithQuery(q) {
      openSearch();
      const inp = $('searchInput');
      if (inp) { inp.value = q; doSearch(q); }
    },
    focusMovieFromToy(chosen, autoPlay = false) {
      if (!chosen) return;
      const existIdx = state.items.findIndex(x => x.id === chosen.id);
      if (existIdx >= 0) state.activeIdx = existIdx;
      else { state.items.unshift(chosen); state.activeIdx = 0; }
      if (window.ORIKA_PLAY) window.ORIKA_PLAY.close();
      switchMode('theater');
      renderHero();
      renderFilmstrip();
      toast(`已锁定主角：《${chosen.title || chosen.fileName}》`);
      if (autoPlay) setTimeout(() => launchCinemaPlay(chosen), 260);
    }
  };

  // ===== ⌘K 双栏聚光检索台 =====
  let searchResultsCache = [];
  let searchFocusIdx = 0;

  function renderSearchPreview(m) {
    const pv = $('searchPreview');
    if (!pv) return;
    if (!m) {
      pv.innerHTML = `
        <div class="sr-pv-empty">
          <div class="sr-pv-ring"></div>
          <strong>聚光预览台</strong>
          <span>输入片名、番号或切换 AI 语义，悬停或按 ↑ ↓ 实时检视作品海报与简介</span>
        </div>
      `;
      return;
    }
    const dur = formatDuration(m.duration);
    const rating = Math.round(Number(m.rating) || 0);
    pv.innerHTML = `
      <div class="sr-pv-card sr-pv-pop">
        <div class="sr-pv-poster">${renderPosterImg(m, 'decoding="async"')}</div>
        <div class="sr-pv-meta-row">
          <span class="meta-chip">${esc(typeText(m.type))}</span>
          ${m.avid ? `<span class="meta-chip">${esc(m.avid)}</span>` : ''}
          ${dur ? `<span class="meta-chip">${esc(dur)}</span>` : ''}
          ${rating ? `<span class="meta-chip" style="color:var(--accent);">★ ${rating}</span>` : ''}
        </div>
        <h4 class="sr-pv-title">${esc(m.title || m.fileName)}</h4>
        <p class="sr-pv-desc">${esc(m.reason || m.overview || m.plot || m.fileName || '')}</p>
        <div class="sr-pv-actions">
          <button class="btn-play" id="srPvStageBtn" style="height:34px;font-size:12px;padding:0 16px;">送上主舞台</button>
          ${isVideoType(m.type) ? `<button class="btn-soft" id="srPvPlayBtn" style="height:34px;font-size:12px;">▶ 立即播放</button>` : ''}
        </div>
      </div>
    `;
    const pickToStage = (autoPlay = false) => {
      const existIdx = state.items.findIndex(x => x.id === m.id);
      if (existIdx >= 0) state.activeIdx = existIdx;
      else { state.items.unshift(m); state.activeIdx = 0; }
      $('searchOverlay').classList.remove('open');
      switchMode('theater');
      renderHero();
      renderFilmstrip();
      playNote(659.25, 0.08, 'triangle', 0.035);
      if (autoPlay) setTimeout(() => launchCinemaPlay(m), 220);
    };
    if ($('srPvStageBtn')) $('srPvStageBtn').onclick = () => pickToStage(false);
    if ($('srPvPlayBtn')) $('srPvPlayBtn').onclick = () => pickToStage(true);
  }

  function setSearchFocus(idx) {
    if (!searchResultsCache.length) return;
    searchFocusIdx = Math.max(0, Math.min(searchResultsCache.length - 1, idx));
    const rows = $('searchList').querySelectorAll('.sr-row');
    rows.forEach((r, i) => {
      const on = i === searchFocusIdx;
      r.classList.toggle('focused', on);
      if (on) r.scrollIntoView({ block: 'nearest' });
    });
    renderSearchPreview(searchResultsCache[searchFocusIdx]);
  }

  function openSearch() {
    $('searchOverlay').classList.add('open');
    const inp = $('searchInput');
    inp.value = '';
    searchResultsCache = state.items.slice(0, 8);
    searchFocusIdx = 0;
    if ($('searchPanel')) $('searchPanel').classList.toggle('ai-mode', !!state.searchAiMode);
    if ($('searchCountNote')) $('searchCountNote').textContent = `快捷直达 · 最近 ${searchResultsCache.length} 部`;
    renderSearchList(searchResultsCache, '最近浏览 / 快捷直达');
    setTimeout(() => inp.focus(), 40);
  }

  function renderSearchList(list, heading = '') {
    const box = $('searchList');
    searchResultsCache = list;
    searchFocusIdx = 0;
    if (!list.length) {
      box.innerHTML = '<div class="sr-empty">没有找到匹配的作品，试试切换关键词或开启 AI 语义检索</div>';
      renderSearchPreview(null);
      return;
    }
    box.innerHTML = (heading ? `<div class="sr-group-label">${esc(heading)}</div>` : '') + list.map((m, i) => `
      <div class="sr-row sr-row-in ${i === 0 ? 'focused' : ''}" data-i="${i}" style="animation-delay:${Math.min(i * 28, 300)}ms">
        <div class="sr-thumb">${renderPosterImg(m, 'loading="lazy" decoding="async"')}</div>
        <div class="sr-info">
          <div class="sr-name">${esc(m.title || m.fileName)}</div>
          <div class="sr-sub">${esc(typeText(m.type))}${m.avid ? ` · ${esc(m.avid)}` : ''}${state.searchAiMode && m.score ? ` · 语义匹配 ${Math.round(Number(m.score) * 100)}%` : ''}</div>
        </div>
        <span class="sr-arrow">↵</span>
      </div>
    `).join('');
    bindAutoOrient(box, '.sr-thumb');
    renderSearchPreview(list[0]);
    box.querySelectorAll('.sr-row').forEach(el => {
      el.onmouseenter = () => setSearchFocus(Number(el.dataset.i));
      el.onclick = () => {
        const chosen = list[Number(el.dataset.i)];
        if (!chosen) return;
        const existIdx = state.items.findIndex(x => x.id === chosen.id);
        if (existIdx >= 0) state.activeIdx = existIdx;
        else { state.items.unshift(chosen); state.activeIdx = 0; }
        $('searchOverlay').classList.remove('open');
        switchMode('theater');
        renderHero();
        renderFilmstrip();
        playNote(659.25, 0.08, 'triangle', 0.035);
      };
    });
  }

  async function doSearch(q) {
    const box = $('searchList');
    if (!q.trim()) {
      openSearch();
      return;
    }
    try {
      let d;
      if (state.searchAiMode) {
        box.innerHTML = '<div class="sr-ai-scanning"><span class="ai-orb-dot"></span><span>AI 正在解析语义氛围与片库向量…</span></div>';
        if ($('searchCountNote')) $('searchCountNote').textContent = 'AI 语义解析中…';
        const r = await fetch('/api/ai/semantic-search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: q.trim(), limit: 20 })
        });
        d = await r.json();
      } else {
        const r = await fetch(`/api/movie/fts-search?q=${encodeURIComponent(q.trim())}${privacyLock.locked ? '&privacy=exclude' : ''}`);
        d = await r.json();
      }
      const raw = d.code === 0 ? (Array.isArray(d.data) ? d.data : (d.data && Array.isArray(d.data.items) ? d.data.items : [])) : [];
      const list = (privacyLock.locked ? raw.filter(m => !isPrivateItem(m)) : raw).slice(0, 20);
      if ($('searchCountNote')) $('searchCountNote').textContent = list.length ? `命中 ${list.length} 部${state.searchAiMode ? ' · AI 语义' : ''}` : '无匹配结果';
      if (!list.length) {
        searchResultsCache = [];
        box.innerHTML = `<div class="sr-empty">${esc(d.msg || `没有找到「${q}」`)}</div>`;
        renderSearchPreview(null);
        return;
      }
      renderSearchList(list, state.searchAiMode ? `AI 语义共鸣 · ${list.length} 部` : `片库精准命中 · ${list.length} 部`);
    } catch (_) {}
  }

  // ===== 色调与音效开关 =====
  function applyPalette(id) {
    const p = PALETTES.find(x => x.id === id) || PALETTES[0];
    document.documentElement.setAttribute('data-palette', p.id);
    localStorage.setItem('orika_stage_palette', p.id);
    $('paletteBtn').textContent = `色调：${p.label}`;
  }

  $('paletteBtn').onclick = e => {
    const cur = document.documentElement.getAttribute('data-palette') || PALETTES[0].id;
    const next = PALETTES[(PALETTES.findIndex(x => x.id === cur) + 1) % PALETTES.length];
    const x = e.clientX || window.innerWidth - 120;
    const y = e.clientY || 36;
    const endR = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));

    playNote(523.25, 0.08, 'sine', 0.03);
    playNote(659.25, 0.12, 'sine', 0.028, 0.05);
    toast(`已切换至「${next.label}」`);

    if (document.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const vt = document.startViewTransition(() => applyPalette(next.id));
      vt.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endR}px at ${x}px ${y}px)`] },
          { duration: 540, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
        );
      }).catch(() => {});
    } else {
      applyPalette(next.id);
    }
  };

  function syncSoundBtn() {
    $('dockSound').textContent = state.soundOn ? '音效开' : '已静音';
  }
  syncSoundBtn();
  $('dockSound').onclick = () => {
    state.soundOn = !state.soundOn;
    localStorage.setItem('orika_stage_sound', state.soundOn ? '1' : '0');
    syncSoundBtn();
    if (state.soundOn) playNote(659.25, 0.09, 'sine', 0.04);
  };

  // ===== v17 影院氛围白噪音机（纯 Web Audio 程序合成：夜雨 / 胶片 / 海浪） =====
  const AMBIENT_MODES = [
    { id: 'off', label: '氛围' },
    { id: 'rain', label: '🌧 夜雨' },
    { id: 'vinyl', label: '🔥 胶片' },
    { id: 'ocean', label: '🌊 海浪' }
  ];
  let ambNodes = null;

  function stopAmbient() {
    if (!ambNodes) return;
    try {
      ambNodes.gain.gain.linearRampToValueAtTime(0.0001, ambNodes.ctx.currentTime + 0.25);
      setTimeout(() => {
        try { ambNodes && ambNodes.src.stop(); } catch (_) {}
        try { ambNodes && ambNodes.lfo && ambNodes.lfo.stop(); } catch (_) {}
        ambNodes = null;
      }, 280);
    } catch (_) { ambNodes = null; }
  }

  function startAmbient(mode) {
    stopAmbient();
    if (mode === 'off') return;
    try {
      const ctx = ensureAudio();
      if (!ctx) return;
      const bufLen = ctx.sampleRate * 3;
      const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < bufLen; i++) {
        const w = Math.random() * 2 - 1;
        if (mode === 'rain') {
          last = (last + 0.08 * w) / 1.08;
          ch[i] = last * 1.9 + (Math.random() < 0.0015 ? (Math.random() - 0.5) * 0.35 : 0);
        } else if (mode === 'vinyl') {
          last = (last + 0.03 * w) / 1.03;
          ch[i] = last * 0.9 + (Math.random() < 0.003 ? (Math.random() - 0.5) * 0.75 : 0);
        } else {
          last = (last + 0.025 * w) / 1.025;
          ch[i] = last * 2.6;
        }
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = mode === 'rain' ? 'bandpass' : 'lowpass';
      filter.frequency.value = mode === 'rain' ? 1100 : (mode === 'vinyl' ? 680 : 380);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(mode === 'vinyl' ? 0.055 : 0.045, ctx.currentTime + 0.6);
      let lfo = null;
      if (mode === 'ocean') {
        lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.frequency.value = 0.14;
        lfoGain.gain.value = 0.028;
        lfo.connect(lfoGain);
        lfoGain.connect(gain.gain);
        lfo.start();
      }
      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start();
      ambNodes = { ctx, src, gain, lfo };
    } catch (_) {}
  }

  if ($('ambientBtn')) {
    $('ambientBtn').onclick = () => {
      const idx = AMBIENT_MODES.findIndex(x => x.id === state.ambientMode);
      const next = AMBIENT_MODES[(idx + 1) % AMBIENT_MODES.length];
      state.ambientMode = next.id;
      $('ambientBtn').textContent = next.label;
      $('ambientBtn').classList.toggle('active', next.id !== 'off');
      startAmbient(next.id);
      toast(next.id === 'off' ? '已关闭影院环境白噪音' : `影院氛围已开启：${next.label}`);
    };
  }

  // ===== 事件绑定 =====
  $('typeBar').addEventListener('click', e => {
    const btn = e.target.closest('.type-btn');
    if (!btn) return;
    document.querySelectorAll('.type-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.type = btn.dataset.type;
    if (state.similarMode) exitSimilarRail(true);
    if (state.continueMode) toggleContinueRail(true);
    if (state.smartRailMode) exitSmartRail(true);
    loadLibrary(false);
  });

  $('wallFilterSelect').onchange = e => { state.filter = e.target.value; loadLibrary(false); };
  $('wallSortSelect').onchange = e => { state.sort = e.target.value; loadLibrary(false); };
  if ($('wallSearchInput')) $('wallSearchInput').oninput = e => { state.wallQuery = e.target.value; renderWall(); };
  if ($('wallRateSelect')) $('wallRateSelect').onchange = e => { state.wallMinRate = Number(e.target.value) || 0; renderWall(); };
  if ($('wallSeriesBtn')) $('wallSeriesBtn').onclick = toggleWallSeriesMode;
  if ($('wallBatchBtn')) {
    $('wallBatchBtn').onclick = () => {
      state.wallBatchMode = !state.wallBatchMode;
      if (!state.wallBatchMode) state.wallSelectedIds.clear();
      $('wallBatchBtn').classList.toggle('active', state.wallBatchMode);
      renderWall();
    };
  }
  if ($('batchSelectAllBtn')) {
    $('batchSelectAllBtn').onclick = () => {
      getFilteredWallItems().forEach(m => state.wallSelectedIds.add(m.id));
      renderWall();
    };
  }
  if ($('batchClearBtn')) {
    $('batchClearBtn').onclick = () => {
      state.wallSelectedIds.clear();
      state.wallBatchMode = false;
      if ($('wallBatchBtn')) $('wallBatchBtn').classList.remove('active');
      renderWall();
    };
  }
  async function runWallBatch(action) {
    const ids = [...state.wallSelectedIds];
    if (!ids.length) { toast('请先点击海报选中作品'); return; }
    try {
      const r = await fetch('/api/movie/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ids, on: true })
      });
      const d = await r.json();
      if (d.code === 0) {
        state.items.forEach(m => {
          if (state.wallSelectedIds.has(m.id)) {
            if (action === 'favorite') m.favorite = 1;
            if (action === 'watched') m.watched = 1;
          }
        });
        playNote(659.25, 0.12, 'triangle', 0.045);
        toast(`已批量更新 ${ids.length} 部作品`);
        state.wallSelectedIds.clear();
        renderWall();
      } else { toast(d.msg || '批量操作失败'); }
    } catch (_) { toast('批量请求失败'); }
  }
  if ($('batchFavBtn')) $('batchFavBtn').onclick = () => runWallBatch('favorite');
  if ($('batchWatchBtn')) $('batchWatchBtn').onclick = () => runWallBatch('watched');
  if ($('searchAiToggleBtn')) {
    $('searchAiToggleBtn').onclick = () => {
      state.searchAiMode = !state.searchAiMode;
      $('searchAiToggleBtn').classList.toggle('active', state.searchAiMode);
      if ($('searchPanel')) $('searchPanel').classList.toggle('ai-mode', state.searchAiMode);
      playNote(state.searchAiMode ? 659.25 : 440, 0.08, 'triangle', 0.035);
      const inp = $('searchInput');
      if (inp) {
        inp.placeholder = state.searchAiMode ? '描述你想看的情绪、剧情或氛围（AI 语义检索）…' : '输入片名、番名、番号或氛围描述搜索片库…';
        if (inp.value.trim()) doSearch(inp.value);
      }
    };
  }
  if ($('searchInput')) {
    $('searchInput').addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSearchFocus(searchFocusIdx + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSearchFocus(searchFocusIdx - 1); }
      else if (e.key === 'Enter' && searchResultsCache[searchFocusIdx]) {
        e.preventDefault();
        const chosen = searchResultsCache[searchFocusIdx];
        const existIdx = state.items.findIndex(x => x.id === chosen.id);
        if (existIdx >= 0) state.activeIdx = existIdx;
        else { state.items.unshift(chosen); state.activeIdx = 0; }
        $('searchOverlay').classList.remove('open');
        switchMode('theater');
        renderHero();
        renderFilmstrip();
        playNote(659.25, 0.08, 'triangle', 0.035);
      }
    });
  }
  $('wallMoreBtn').onclick = () => { state.page += 1; loadLibrary(true); };

  $('dockTheater').onclick = () => switchMode('theater');
  $('dockWall').onclick = () => switchMode('wall');
  if ($('dockPlaylist')) $('dockPlaylist').onclick = () => switchMode('playlist');
  if ($('dockMuse')) $('dockMuse').onclick = () => switchMode('muse');
  if ($('dockTags')) $('dockTags').onclick = () => switchMode('tags');
  if ($('dockOnline')) $('dockOnline').onclick = () => switchMode('online');
  if ($('dockRadar')) $('dockRadar').onclick = () => switchMode('radar');
  if ($('dockStats')) $('dockStats').onclick = () => switchMode('stats');
  if ($('dockConsole')) $('dockConsole').onclick = () => switchMode('console');
  $('dockPick').onclick = () => window.ORIKA_PLAY && window.ORIKA_PLAY.open();
  syncRitualBtn();
  if ($('dockRitual')) {
    $('dockRitual').onclick = () => {
      const idx = RITUAL_MODES.findIndex(x => x.id === ritualPref);
      const next = RITUAL_MODES[(idx + 1) % RITUAL_MODES.length];
      ritualPref = next.id;
      localStorage.setItem('orika_stage_ritual', ritualPref);
      syncRitualBtn();
      playNote(587.33, 0.08, 'sine', 0.035);
      toast(`立即播放联动动效已切换为「${next.label}」`);
    };
  }
  if ($('dockSearch')) $('dockSearch').onclick = openSearch;
  $('topSearchBtn').onclick = openSearch;
  if ($('topAiBtn')) $('topAiBtn').onclick = () => window.ORIKA_STUDIO && window.ORIKA_STUDIO.openAiStudio(state.items[state.activeIdx] || null, 'global', $('topAiBtn'));
  if ($('zenBtn')) $('zenBtn').onclick = () => toggleZenMode(false);
  if ($('zenExitFab')) $('zenExitFab').onclick = () => toggleZenMode(true);
  if ($('shortcutsBtn')) $('shortcutsBtn').onclick = () => window.ORIKA_EXTRAS && window.ORIKA_EXTRAS.toggleShortcutsModal();
  if (window.ORIKA_PLAY) window.ORIKA_PLAY.initControls();
  if (window.ORIKA_MODULES) window.ORIKA_MODULES.initControls();
  if (window.ORIKA_EXTRAS) window.ORIKA_EXTRAS.initControls();
  if (window.ORIKA_STUDIO) window.ORIKA_STUDIO.initControls();
  if (window.ORIKA_ONLINE) window.ORIKA_ONLINE.initControls();
  $('closePlayerBtn').onclick = closePlayer;
  if ($('playerSpeedBtn')) {
    const SPEEDS = [1.0, 1.25, 1.5, 2.0];
    $('playerSpeedBtn').onclick = () => {
      const video = $('stageVideo');
      const idx = SPEEDS.indexOf(state.playbackRate);
      state.playbackRate = SPEEDS[(idx + 1) % SPEEDS.length];
      if (video) video.playbackRate = state.playbackRate;
      $('playerSpeedBtn').textContent = `${state.playbackRate.toFixed(state.playbackRate % 1 === 0 ? 1 : 2)}x`;
      playNote(587.33, 0.06, 'sine', 0.03);
      toast(`播放倍速：${$('playerSpeedBtn').textContent}`);
    };
  }
  if ($('playerPotBtn')) {
    $('playerPotBtn').onclick = () => {
      const video = $('stageVideo');
      const curId = video && video._movieId;
      const m = state.items.find(x => x.id === curId) || state.items[state.activeIdx];
      closePlayer();
      if (m) openExternalPlayer(m, $('heroPotBtn'));
    };
  }

  $('pickOverlay').onclick = e => { if (e.target.id === 'pickOverlay' && window.ORIKA_PLAY) window.ORIKA_PLAY.close(); };
  $('searchOverlay').onclick = e => { if (e.target.id === 'searchOverlay') $('searchOverlay').classList.remove('open'); };
  $('searchInput').addEventListener('input', e => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => doSearch(e.target.value), 180);
  });

  let wheelLock = 0;
  window.addEventListener('wheel', e => {
    if (state.mode !== 'theater') return;
    if (document.querySelector('.overlay.open, .player-overlay.open')) return;
    const now = Date.now();
    if (now - wheelLock < 220) return;
    if (Math.abs(e.deltaY) > 16 || Math.abs(e.deltaX) > 16) {
      wheelLock = now;
      selectIndex(state.activeIdx + ((e.deltaY + e.deltaX) > 0 ? 1 : -1));
    }
  }, { passive: true });

  window.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openSearch();
      return;
    }
    if (e.key === 'Escape') {
      if (window.ORIKA_PLAY) window.ORIKA_PLAY.close();
      ['searchOverlay', 'noteModalOverlay', 'infoModalOverlay', 'posterLightbox', 'shortcutsOverlay', 'playlistPickerOverlay', 'coverStudioOverlay', 'aiStudioOverlay', 'onlineReaderOverlay', 'vaultLockOverlay'].forEach(id => {
        const el = $(id); if (el) el.classList.remove('open');
      });
      if ($('playerOverlay').classList.contains('open')) closePlayer();
      if (state.zenMode) toggleZenMode(true);
      return;
    }

    // 高清灯箱打开时支持左右键切图
    if ($('posterLightbox') && $('posterLightbox').classList.contains('open')) {
      if (e.key === 'ArrowRight' && window.ORIKA_EXTRAS) { selectIndex(state.activeIdx + 1); window.ORIKA_EXTRAS.openLightbox(state.items[state.activeIdx]); }
      if (e.key === 'ArrowLeft' && window.ORIKA_EXTRAS) { selectIndex(state.activeIdx - 1); window.ORIKA_EXTRAS.openLightbox(state.items[state.activeIdx]); }
      return;
    }

    // 内嵌播放器快捷键：空格暂停/继续、左右快进快退 10 秒、F 全屏
    if ($('playerOverlay').classList.contains('open')) {
      const video = $('stageVideo');
      if (!video) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (video.paused) video.play().catch(() => {}); else video.pause();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
        toast('快进 +10s');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 10);
        toast('后退 -10s');
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else video.requestFullscreen && video.requestFullscreen().catch(() => {});
      }
      return;
    }

    if (isTyping) return;

    if (e.key === '?' || (e.shiftKey && e.key === '/')) {
      e.preventDefault();
      if (window.ORIKA_EXTRAS) window.ORIKA_EXTRAS.toggleShortcutsModal();
      return;
    }

    if (state.mode === 'theater' && !document.querySelector('.overlay.open, .player-overlay.open')) {
      if (e.key === 'ArrowRight') selectIndex(state.activeIdx + 1);
      if (e.key === 'ArrowLeft') selectIndex(state.activeIdx - 1);
      if (e.key.toLowerCase() === 'r') shuffleRandomHero();
      if (e.key.toLowerCase() === 'z') toggleZenMode(false);
    }
  });

  // 启动
  applyPalette(localStorage.getItem('orika_stage_palette') || 'twilight');
  (async function init() {
    await initPrivacyLock();
    await loadProgressMap();
    await loadLibrary(false);
  })();
})();

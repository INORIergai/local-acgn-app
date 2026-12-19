/* ==========================================================================
   ORIKA Stage v10 · 播单（横竖比自适应） + 私人影院护照（真实女优头像星云 + 完整海报票根）
   ========================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  function getApi() {
    return window.ORIKA_STAGE || null;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 GB';
    const gb = n / (1024 * 1024 * 1024);
    if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`;
    return `${gb.toFixed(1)} GB`;
  }

  function resolveAvatarUrl(avatar) {
    if (!avatar) return '';
    const s = String(avatar).trim();
    if (!s) return '';
    if (s.startsWith('/')) return s;
    if (/^https?:\/\//i.test(s)) return `/api/movie/poster/proxy?url=${encodeURIComponent(s)}`;
    return `/avatars/${encodeURIComponent(s.split(/[\\/]/).pop())}`;
  }

  // ===== 1. 实体海报 B 飞入播单口袋 C =====
  function flyPosterToPocket(posterUrl, fromRect, toRect, onArrive) {
    const card = document.createElement('div');
    card.className = 'flying-poster-card';
    card.style.left = `${fromRect.left}px`;
    card.style.top = `${fromRect.top}px`;
    card.style.width = `${fromRect.width}px`;
    card.style.height = `${fromRect.height}px`;
    if (posterUrl) card.innerHTML = `<img src="${posterUrl}" alt="">`;
    document.body.appendChild(card);

    const sx = fromRect.left + fromRect.width / 2;
    const sy = fromRect.top + fromRect.height / 2;
    const tx = toRect.left + toRect.width / 2;
    const ty = toRect.top + toRect.height / 2;
    const cx = (sx + tx) / 2;
    const cy = Math.min(sy, ty) - 110;

    const start = performance.now();
    const dur = 460;

    function step(now) {
      const t = Math.min(1, (now - start) / dur);
      const ease = 1 - Math.pow(1 - t, 3);
      const mt = 1 - ease;
      const x = mt * mt * sx + 2 * mt * ease * cx + ease * ease * tx;
      const y = mt * mt * sy + 2 * mt * ease * cy + ease * ease * ty;
      const scale = 1 - ease * 0.82;
      card.style.left = `${x - (fromRect.width * scale) / 2}px`;
      card.style.top = `${y - (fromRect.height * scale) / 2}px`;
      card.style.width = `${fromRect.width * scale}px`;
      card.style.height = `${fromRect.height * scale}px`;
      card.style.transform = `rotate(${ease * 18}deg)`;
      card.style.opacity = String(1 - ease * 0.25);

      if (t < 1) requestAnimationFrame(step);
      else { card.remove(); if (onArrive) onArrive(); }
    }
    requestAnimationFrame(step);
  }

  // ===== 2. 主舞台「+ 播单」弹窗 =====
  async function openPlaylistPicker(movie) {
    const api = getApi();
    const overlay = $('playlistPickerOverlay');
    const listBox = $('playlistPickerList');
    if (!overlay || !listBox || !api || !movie) return;

    overlay.classList.add('open');
    listBox.innerHTML = '<div style="padding:28px;text-align:center;color:var(--muted);">正在读取你的播单…</div>';

    try {
      const r = await fetch('/api/playlist');
      const d = await r.json();
      const lists = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];

      if (!lists.length) {
        listBox.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted);font-size:13px;">还没有播单，在下方输入名字新建一个吧</div>';
      } else {
        listBox.innerHTML = lists.map(pl => `
          <button class="pl-pick-row" data-pl-id="${pl.id}">
            <span class="pl-pick-name">${api.esc(pl.name)}</span>
            <span class="pl-pick-count" data-count-for="${pl.id}">${Number(pl.movieCount || 0)} 部</span>
          </button>
        `).join('');

        listBox.querySelectorAll('.pl-pick-row').forEach(row => {
          row.onclick = async () => {
            const plId = row.dataset.plId;
            const res = await fetch(`/api/playlist/${plId}/add`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ movieId: movie.id })
            });
            const jr = await res.json();
            if (jr.code !== 0) { api.toast(jr.msg || '加入失败'); return; }

            const posterBox = $('stagePosterBox');
            const fromRect = posterBox ? posterBox.getBoundingClientRect() : { left: window.innerWidth * 0.6, top: 200, width: 220, height: 300 };
            const toRect = row.getBoundingClientRect();
            api.playNote(523.25, 0.08, 'sine', 0.04);

            flyPosterToPocket(api.getPosterUrl(movie), fromRect, toRect, () => {
              row.classList.add('pocket-catch');
              const cntEl = row.querySelector(`[data-count-for="${plId}"]`);
              if (cntEl) cntEl.textContent = `${(parseInt(cntEl.textContent, 10) || 0) + 1} 部`;
              api.spawnBurst(toRect.left + toRect.width / 2, toRect.top + toRect.height / 2, 22, ['#e5c690', '#fff4d6', '#9cd4a5'], 5.2);
              api.playNote(783.99, 0.16, 'triangle', 0.055);
              api.toast(`已装入播单「${row.querySelector('.pl-pick-name').textContent}」`);
              setTimeout(() => overlay.classList.remove('open'), 420);
            });
          };
        });
      }
    } catch (_) {
      listBox.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted);">读取播单失败</div>';
    }

    const createBtn = $('plQuickCreateBtn');
    const createInp = $('plQuickCreateInput');
    if (createBtn && createInp) {
      createBtn.onclick = async () => {
        const name = createInp.value.trim();
        if (!name) return;
        const r = await fetch('/api/playlist/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, description: '' })
        });
        const d = await r.json();
        if (d.code === 0) {
          createInp.value = '';
          api.playNote(659.25, 0.1, 'triangle', 0.045);
          openPlaylistPicker(movie);
        } else {
          api.toast(d.msg || '创建失败');
        }
      };
    }
  }

  // ===== 3. 视图三：「我的播单」焦点展台（横竖版自动适配！） =====
  let cachedPlaylists = [];
  let focusedPlId = null;

  async function renderPlaylists() {
    const api = getApi();
    const wrap = $('playlistBody');
    if (!wrap || !api) return;

    wrap.innerHTML = '<div style="padding:64px 0;text-align:center;color:var(--muted);">正在展开你的私人片单展台…</div>';
    try {
      const r = await fetch('/api/playlist');
      const d = await r.json();
      cachedPlaylists = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];

      if (!cachedPlaylists.length) {
        wrap.innerHTML = `
          <div class="editorial-empty">
            <div class="eyebrow-pill">播单展台</div>
            <h2>还没有创建私人播单</h2>
            <p>建一个专属合集，之后在主舞台点「+ 播单」就能把海报直接飞装进来。</p>
            <button class="btn-play" id="plEmptyCreateBtn">+ 新建第一个播单</button>
          </div>
        `;
        $('plEmptyCreateBtn').onclick = promptCreatePlaylist;
        return;
      }

      if (!focusedPlId || !cachedPlaylists.some(x => x.id === focusedPlId)) {
        focusedPlId = cachedPlaylists[0].id;
      }
      await renderFocusedPlaylistStage();
    } catch (_) {
      wrap.innerHTML = '<div style="padding:48px 0;text-align:center;color:var(--muted);">读取播单失败</div>';
    }
  }

  async function renderFocusedPlaylistStage() {
    const api = getApi();
    const wrap = $('playlistBody');
    if (!wrap || !api || !focusedPlId) return;

    let detail = null;
    try {
      const r = await fetch(`/api/playlist/${focusedPlId}`);
      const d = await r.json();
      if (d.code === 0 && d.data) detail = d.data;
    } catch (_) {}

    const pl = detail || cachedPlaylists.find(x => x.id === focusedPlId) || cachedPlaylists[0];
    const movies = Array.isArray(pl.movies) ? pl.movies : [];
    const covers = movies.slice(0, 3);

    wrap.innerHTML = `
      <div class="pl-stage-shell">
        <section class="pl-hero-showcase">
          <div class="pl-hero-box">
            <div class="pl-hero-stack" id="plHeroStack">
              ${covers.length
                ? covers.map((m, idx) => `<div class="pl-hero-disc d${idx}">${api.renderPosterImg(m)}</div>`).join('')
                : '<div class="pl-hero-disc d0 empty">空收藏盒</div>'}
            </div>
            <div class="pl-hero-info">
              <div class="eyebrow-pill">当前聚焦播单 · ${movies.length} 部藏品</div>
              <h2 class="pl-hero-title">${api.esc(pl.name)}</h2>
              <p class="pl-hero-desc">${api.esc(pl.description || '悬停右侧胶片卡槽可抽出任意一部（自动按原图横竖比舒展），点击送上主舞台。')}</p>
              <div class="pl-hero-cta">
                ${movies.length ? `<button class="btn-play" id="plPlayFirstBtn" style="height:42px;font-size:14px;">▶ 开播首部作品</button>` : ''}
                <button class="btn-soft" id="plStageNewBtn" style="height:42px;">+ 新建播单</button>
              </div>
            </div>
          </div>

          <div class="pl-slot-rail" id="plSlotRail">
            ${movies.length
              ? movies.map((m, i) => `
                  <div class="pl-slot-card" data-slot-idx="${i}">
                    <div class="pl-slot-head-row">
                      <div class="pl-slot-index">${String(i + 1).padStart(2, '0')}</div>
                      <div class="pl-slot-order-btns">
                        ${i > 0 ? `<button class="pl-order-btn" data-move-idx="${i}" data-move-dir="-1" title="前移一位">←</button>` : ''}
                        ${i < movies.length - 1 ? `<button class="pl-order-btn" data-move-idx="${i}" data-move-dir="1" title="后移一位">→</button>` : ''}
                      </div>
                    </div>
                    <div class="pl-slot-art">
                      ${api.renderPosterImg(m, 'loading="lazy"')}
                      <button class="pl-remove-btn" data-remove-id="${m.id}" title="从播单移出">×</button>
                    </div>
                    <div class="pl-slot-name">${api.esc(m.title || m.fileName)}</div>
                  </div>
                `).join('')
              : '<div class="pl-slot-empty">这个播单还是空的，去主舞台点「+ 播单」把喜欢的作品飞装进来吧。</div>'}
          </div>
        </section>

        <section class="pl-crate-bar">
          <div class="pl-crate-label">切换其他播单（共 ${cachedPlaylists.length} 盒）</div>
          <div class="pl-crate-spines" id="plCrateSpines">
            ${cachedPlaylists.map(item => `
              <button class="pl-spine ${item.id === pl.id ? 'active' : ''}" data-spine-id="${item.id}">
                <span class="pl-spine-name">${api.esc(item.name)}</span>
                <span class="pl-spine-cnt">${Number(item.movieCount || 0)}</span>
              </button>
            `).join('')}
          </div>
        </section>
      </div>
    `;

    // 关键：为播单蓝光盒与右侧横向胶片卡槽全部绑定横竖比自动探测！
    if (api.bindAutoOrient) {
      api.bindAutoOrient(wrap, '.pl-slot-card');
      api.bindAutoOrient(wrap, '.pl-hero-disc');
    }

    const playFirst = $('plPlayFirstBtn');
    if (playFirst && movies[0]) playFirst.onclick = () => api.focusMovieFromToy(movies[0], true);
    const newBtn = $('plStageNewBtn');
    if (newBtn) newBtn.onclick = promptCreatePlaylist;

    wrap.querySelectorAll('.pl-spine').forEach(sp => {
      sp.onclick = () => {
        const id = Number(sp.dataset.spineId);
        if (id === focusedPlId) return;
        focusedPlId = id;
        api.playNote(493.88, 0.06, 'triangle', 0.035);
        api.playNote(659.25, 0.09, 'sine', 0.03, 0.04);
        renderFocusedPlaylistStage();
      };
    });

    wrap.querySelectorAll('.pl-slot-card').forEach(card => {
      card.onclick = async e => {
        const moveBtn = e.target.closest('.pl-order-btn');
        if (moveBtn) {
          e.stopPropagation();
          const idx = Number(moveBtn.dataset.moveIdx);
          const dir = Number(moveBtn.dataset.moveDir);
          const targetIdx = idx + dir;
          if (targetIdx >= 0 && targetIdx < movies.length) {
            const swapped = movies.slice();
            const tmp = swapped[idx];
            swapped[idx] = swapped[targetIdx];
            swapped[targetIdx] = tmp;
            const orders = swapped.map((it, k) => ({ movieId: it.id, sortOrder: k + 1 }));
            const rr = await fetch(`/api/playlist/${pl.id}/reorder`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ orders })
            });
            const jr = await rr.json();
            if (jr.code === 0) {
              api.playNote(587.33, 0.06, 'triangle', 0.035);
              renderFocusedPlaylistStage();
            }
          }
          return;
        }
        const remId = e.target.getAttribute('data-remove-id');
        if (remId) {
          e.stopPropagation();
          const rr = await fetch(`/api/playlist/${pl.id}/remove`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ movieId: Number(remId) })
          });
          const jr = await rr.json();
          if (jr.code === 0) {
            const rect = card.getBoundingClientRect();
            api.spawnBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 18, ['#e5c690', '#e08996'], 4.8);
            api.playNote(320, 0.08, 'sine', 0.035);
            card.classList.add('eject-out');
            setTimeout(() => renderPlaylists(), 280);
          }
          return;
        }
        const m = movies[Number(card.dataset.slotIdx)];
        if (m) api.focusMovieFromToy(m);
      };
    });
  }

  async function promptCreatePlaylist() {
    const name = prompt('给新播单起个名字：');
    if (!name || !name.trim()) return;
    const r = await fetch('/api/playlist/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), description: '' })
    });
    const d = await r.json();
    const api = getApi();
    if (d.code === 0) {
      focusedPlId = d.data && d.data.id ? Number(d.data.id) : null;
      if (api) { api.playNote(659.25, 0.12, 'triangle', 0.045); api.toast(`已新建播单「${name.trim()}」`); }
      renderPlaylists();
    }
  }

  // ===== 4. 视图四：「私人影院护照 + 常驻缪斯女优头像廊 + 完整海报票根匣」 =====
  async function renderStats() {
    const api = getApi();
    const wrap = $('statsBody');
    if (!wrap || !api) return;
    wrap.innerHTML = '<div style="padding:64px 0;text-align:center;color:var(--muted);">正在翻开你的私人影院护照…</div>';

    try {
      const [ovRes, stRes, tagRes, actRes, recentRes, yearRes, prodRes, fmtRes] = await Promise.all([
        fetch('/api/stats/overview').then(r => r.json()).catch(() => ({})),
        fetch('/api/stats/story').then(r => r.json()).catch(() => ({})),
        fetch('/api/stats/top-tags?limit=16').then(r => r.json()).catch(() => ({})),
        fetch('/api/stats/top-actresses?limit=10').then(r => r.json()).catch(() => ({})),
        // 关键修复：直接查 sort=lastplay 的完整 movies 记录，保证 100% 带完整 posterPath/localPosterPath/filePath！
        fetch('/api/movie?type=all&sort=lastplay&page=1&pageSize=10').then(r => r.json()).catch(() => ({})),
        fetch('/api/stats/by-year').then(r => r.json()).catch(() => ({})),
        fetch('/api/stats/by-producer').then(r => r.json()).catch(() => ({})),
        fetch('/api/stats/by-format').then(r => r.json()).catch(() => ({}))
      ]);

      const ov = (ovRes.code === 0 && ovRes.data) ? ovRes.data : {};
      const stories = (stRes.code === 0 && stRes.data && Array.isArray(stRes.data.stories))
        ? stRes.data.stories.map(s => (typeof s === 'string' ? s : (s.text || s.summary || ''))).filter(Boolean)
        : [];
      const tags = (tagRes.code === 0 && Array.isArray(tagRes.data)) ? tagRes.data : [];
      const actresses = (actRes.code === 0 && Array.isArray(actRes.data)) ? actRes.data : [];
      const history = (recentRes.code === 0 && Array.isArray(recentRes.data)) ? recentRes.data : [];
      const years = (yearRes.code === 0 && Array.isArray(yearRes.data)) ? yearRes.data.filter(x => x.year && Number(x.count) > 0).slice(0, 12).reverse() : [];
      const producers = (prodRes.code === 0 && Array.isArray(prodRes.data)) ? prodRes.data.filter(x => x.producer && Number(x.count) > 0).slice(0, 8) : [];
      const formats = (fmtRes.code === 0 && Array.isArray(fmtRes.data)) ? fmtRes.data.slice(0, 6) : [];
      const maxYearCnt = years.reduce((mx, y) => Math.max(mx, Number(y.count || 1)), 1);
      const maxProdCnt = producers.reduce((mx, p) => Math.max(mx, Number(p.count || 1)), 1);

      const total = Number(ov.totalMovies || 0);
      const watched = Number(ov.watchedCount || 0);
      const fav = Number(ov.favoriteCount || 0);
      const plays = Number(ov.totalPlays || 0);
      const pct = total > 0 ? Math.round((watched / total) * 100) : 0;
      const ringDeg = Math.round((pct / 100) * 360);

      const maxTagCnt = tags.reduce((mx, t) => Math.max(mx, Number(t.movieCount || t.count || 1)), 1);
      const latest = history[0] || null;
      const olderHistory = history.slice(1, 8);
      let storyIdx = 0;

      wrap.innerHTML = `
        <div class="passport-layout">
          <!-- 左列：私人影院护照 + 常驻缪斯女优头像廊 + 口味引力场 -->
          <article class="cinema-passport">
            <div class="passport-top">
              <div class="passport-dial" style="--dial-deg:${ringDeg}deg;">
                <div class="passport-dial-inner">
                  <strong>${pct}%</strong>
                  <span>已看进度</span>
                </div>
              </div>
              <div class="passport-headline">
                <div class="eyebrow-pill">ORIKA CINEMA PASSPORT</div>
                <h2>馆藏 ${total} 部 · ${formatBytes(ov.totalSize)}</h2>
                <div class="passport-submetrics">
                  <span>已看 <b>${watched}</b></span>
                  <span>·</span>
                  <span>典藏 <b>${fav}</b></span>
                  <span>·</span>
                  <span>累计开播 <b>${plays}</b> 次</span>
                </div>
              </div>
            </div>

            ${stories.length ? `
              <div class="story-deck-wrap">
                <div class="story-deck-head">
                  <span>影院观察手记（点击便签翻阅下一条）</span>
                  <span id="storyCounter">01 / ${String(stories.length).padStart(2, '0')}</span>
                </div>
                <div class="story-card-stack" id="storyCardStack" title="点击翻到下一条">
                  <div class="story-card-back"></div>
                  <div class="story-card-front" id="storyCardFront">
                    <div class="story-quote-mark">“</div>
                    <div class="story-text" id="storyText">${api.esc(stories[0])}</div>
                  </div>
                </div>
              </div>
            ` : ''}

            <!-- 新增：常驻缪斯 · 真实演员/女优头像廊（点击直达人物特辑画册） -->
            ${actresses.length ? `
              <div class="muse-section">
                <div class="taste-head">常驻缪斯 · 馆藏人物 Top ${actresses.length}（点头像进入特辑画册）</div>
                <div class="muse-rail">
                  ${actresses.map((a, idx) => {
                    const av = resolveAvatarUrl(a.avatar);
                    const initial = (a.name || '?').slice(0, 1);
                    return `
                      <button class="muse-card ${idx < 3 ? 'top-tier' : ''}" data-muse-id="${a.id || ''}" data-muse-q="${api.esc(a.name)}">
                        <div class="muse-avatar">
                          ${av
                            ? `<img src="${api.esc(av)}" alt="${api.esc(a.name)}" loading="lazy" onerror="this.outerHTML='<span class=muse-initial>${api.esc(initial)}</span>'">`
                            : `<span class="muse-initial">${api.esc(initial)}</span>`}
                          <span class="muse-count">${Number(a.movieCount || 0)}</span>
                        </div>
                        <span class="muse-name">${api.esc(a.name)}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}

            ${tags.length ? `
              <div class="taste-field">
                <div class="taste-head">高频口味引力场（点标签直达检索）</div>
                <div class="taste-cloud">
                  ${tags.map((t, i) => {
                    const cnt = Number(t.movieCount || t.count || 0);
                    const ratio = cnt / maxTagCnt;
                    const tier = i < 2 ? 'major' : (ratio > 0.45 ? 'mid' : 'minor');
                    const name = t.name || t.tag || '';
                    return `<button class="taste-pill ${tier}" data-tag-q="${api.esc(name)}">${api.esc(name)} <i>${cnt}</i></button>`;
                  }).join('')}
                </div>
              </div>
            ` : ''}

            ${years.length ? `
              <div class="stats-chart-block">
                <div class="taste-head">馆藏年代分布（点击年份检索）</div>
                <div class="year-bar-chart">
                  ${years.map(y => {
                    const hPct = Math.max(10, Math.round((Number(y.count) / maxYearCnt) * 100));
                    return `
                      <button class="year-bar-col" data-year-q="${api.esc(y.year)}" title="${api.esc(y.year)} 年：${y.count} 部">
                        <span class="yb-cnt">${y.count}</span>
                        <span class="yb-track"><i class="yb-fill" style="height:${hPct}%"></i></span>
                        <span class="yb-lbl">${api.esc(String(y.year).slice(-2))}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}

            ${producers.length ? `
              <div class="stats-chart-block">
                <div class="taste-head">常驻制作商 Top ${producers.length}</div>
                <div class="producer-rank-list">
                  ${producers.map(p => {
                    const wPct = Math.max(8, Math.round((Number(p.count) / maxProdCnt) * 100));
                    return `
                      <button class="prod-rank-row" data-prod-q="${api.esc(p.producer)}">
                        <span class="pr-name">${api.esc(p.producer)}</span>
                        <span class="pr-track"><i style="width:${wPct}%"></i></span>
                        <span class="pr-cnt">${p.count}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}

            ${formats.length ? `
              <div class="stats-fmt-row">
                ${formats.map(f => `<span class="meta-chip">${api.esc(String(f.format || f.ext || '未知').toUpperCase())} · ${f.count}</span>`).join('')}
              </div>
            ` : ''}
          </article>

          <!-- 右列：最近放映实体票根匣（完整海报 + 自动横竖比适配） -->
          <aside class="ticket-column">
            <div class="ticket-col-head">最近放映票根（点击重返主舞台）</div>
            ${latest ? `
              <div class="hero-ticket" id="heroTicket">
                <div class="ticket-art">${api.renderPosterImg(latest)}</div>
                <div class="ticket-perf"></div>
                <div class="ticket-stub">
                  <span class="ticket-badge">LAST SCREENING${latest.playCount ? ` · 播放 ${latest.playCount} 次` : ''}</span>
                  <strong>${api.esc(latest.title || latest.fileName)}</strong>
                  <div class="ticket-actions">
                    <button class="btn-play" id="ticketResumeBtn" style="height:36px;font-size:12px;padding:0 16px;">▶ 回到舞台重温</button>
                  </div>
                </div>
              </div>
            ` : '<div class="editorial-empty" style="padding:36px 20px;">还没有观影记录，去主舞台开播第一部吧</div>'}

            ${olderHistory.length ? `
              <div class="ticket-stack-list">
                ${olderHistory.map((m, i) => `
                  <button class="mini-ticket" data-hist-idx="${i + 1}">
                    <div class="mini-ticket-thumb">${api.renderPosterImg(m, 'loading="lazy"')}</div>
                    <div class="mini-ticket-meta">
                      <span class="mini-ticket-name">${api.esc(m.title || m.fileName)}</span>
                      <span class="mini-ticket-sub">${m.avid ? api.esc(m.avid) : (m.playCount ? `已播 ${m.playCount} 次` : '最近浏览')}</span>
                    </div>
                    <span class="mini-ticket-go">重温 →</span>
                  </button>
                `).join('')}
              </div>
            ` : ''}
          </aside>
        </div>
      `;

      // 票根海报自动适配横竖比
      if (api.bindAutoOrient) {
        api.bindAutoOrient(wrap, '.hero-ticket');
        api.bindAutoOrient(wrap, '.mini-ticket');
      }

      const stack = $('storyCardStack');
      if (stack && stories.length > 1) {
        stack.onclick = () => {
          const front = $('storyCardFront');
          if (!front) return;
          front.classList.add('flip-away');
          api.playNote(587.33, 0.06, 'triangle', 0.035);
          setTimeout(() => {
            storyIdx = (storyIdx + 1) % stories.length;
            $('storyText').textContent = stories[storyIdx];
            $('storyCounter').textContent = `${String(storyIdx + 1).padStart(2, '0')} / ${String(stories.length).padStart(2, '0')}`;
            front.classList.remove('flip-away');
            front.classList.add('flip-in');
            setTimeout(() => front.classList.remove('flip-in'), 240);
          }, 200);
        };
      }

      wrap.querySelectorAll('.muse-card').forEach(btn => {
        btn.onclick = () => {
          const id = btn.dataset.museId ? Number(btn.dataset.museId) : null;
          const q = btn.dataset.museQ;
          if (api.openMuse) api.openMuse(id, q);
          else if (q && api.openSearchWithQuery) api.openSearchWithQuery(q);
        };
      });

      wrap.querySelectorAll('.taste-pill').forEach(btn => {
        btn.onclick = () => {
          const q = btn.dataset.tagQ;
          if (q && api.openTags) api.openTags(q);
          else if (q && api.openSearchWithQuery) api.openSearchWithQuery(q);
        };
      });

      wrap.querySelectorAll('.year-bar-col').forEach(btn => {
        btn.onclick = () => {
          const q = btn.dataset.yearQ;
          if (q && api.openSearchWithQuery) api.openSearchWithQuery(q);
        };
      });

      wrap.querySelectorAll('.prod-rank-row').forEach(btn => {
        btn.onclick = () => {
          const q = btn.dataset.prodQ;
          if (q && api.openSearchWithQuery) api.openSearchWithQuery(q);
        };
      });

      const resumeBtn = $('ticketResumeBtn');
      if (resumeBtn && latest) resumeBtn.onclick = () => api.focusMovieFromToy(latest, true);
      const heroTicket = $('heroTicket');
      if (heroTicket && latest) {
        heroTicket.onclick = e => {
          if (e.target.id === 'ticketResumeBtn') return;
          api.focusMovieFromToy(latest);
        };
      }
      wrap.querySelectorAll('.mini-ticket').forEach(el => {
        el.onclick = () => {
          const m = history[Number(el.dataset.histIdx)];
          if (m) api.focusMovieFromToy(m);
        };
      });
    } catch (_) {
      wrap.innerHTML = '<div style="padding:48px 0;text-align:center;color:var(--muted);">读取观影护照失败</div>';
    }
  }

  // ===== 4. 视图五：缪斯特辑 · 人物画册（左栏一览 → 头像弧线飞跃落座 → 啪地打出头号代表作 + 核心看点） =====
  let activeMuseId = null;
  let museFilter = 'all'; // all | followed
  let museKeyword = '';
  let cachedMuses = [];

  function formatMin(sec) {
    const s = Number(sec) || 0;
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}小时${m}分` : `${m}分钟`;
  }

  function pickMasterpiece(movies) {
    if (!movies || !movies.length) return { hero: null, rest: [] };
    const scored = movies.map((m, idx) => ({
      m,
      idx,
      score:
        (Number(m.rating) || 0) * 100 +
        (m.favorite ? 60 : 0) +
        (Number(m.playCount) || 0) * 12 +
        (m.overview || m.plot ? 8 : 0) -
        idx * 0.1
    })).sort((a, b) => b.score - a.score);
    const hero = scored[0].m;
    const rest = movies.filter(x => x.id !== hero.id);
    return { hero, rest };
  }

  function buildHighlights(m) {
    const badges = [];
    const r = Math.round(Number(m.rating) || 0);
    if (r >= 5) badges.push({ cls: 'gold', text: '★ 5星神作' });
    else if (r >= 4) badges.push({ cls: 'gold', text: `★ ${r}星力荐` });
    else if (r > 0) badges.push({ cls: '', text: `★ ${r}星` });
    if (m.favorite) badges.push({ cls: 'rose', text: '♥ 已典藏' });
    if (Number(m.playCount) > 0) badges.push({ cls: 'ice', text: `热播 ${m.playCount} 次` });
    else if (!m.watched) badges.push({ cls: 'mint', text: '✨ 尚未观看' });
    if (m.avid) badges.push({ cls: '', text: m.avid });
    const dur = formatMin(m.duration);
    if (dur) badges.push({ cls: '', text: dur });
    if (m.releaseDate) badges.push({ cls: '', text: String(m.releaseDate).slice(0, 10) });
    return badges;
  }

  // 物理飞行：头像分身从左侧名录沿抛物线飞跃到右侧主角肖像座
  function flyAvatarToStage(avUrl, initial, fromRect, toRect, onArrive) {
    const flyer = document.createElement('div');
    flyer.className = 'flying-muse-avatar';
    flyer.style.left = `${fromRect.left}px`;
    flyer.style.top = `${fromRect.top}px`;
    flyer.style.width = `${fromRect.width}px`;
    flyer.style.height = `${fromRect.height}px`;
    flyer.innerHTML = avUrl
      ? `<img src="${avUrl}" alt="">`
      : `<span>${initial}</span>`;
    document.body.appendChild(flyer);

    const sx = fromRect.left + fromRect.width / 2;
    const sy = fromRect.top + fromRect.height / 2;
    const tx = toRect.left + toRect.width / 2;
    const ty = toRect.top + toRect.height / 2;
    const cx = (sx + tx) / 2;
    const cy = Math.min(sy, ty) - Math.max(95, Math.abs(tx - sx) * 0.22);

    const start = performance.now();
    const dur = 400;

    function step(now) {
      const t = Math.min(1, (now - start) / dur);
      const ease = 1 - Math.pow(1 - t, 3);
      const mt = 1 - ease;
      const x = mt * mt * sx + 2 * mt * ease * cx + ease * ease * tx;
      const y = mt * mt * sy + 2 * mt * ease * cy + ease * ease * ty;
      const w = fromRect.width + (toRect.width - fromRect.width) * ease;
      const h = fromRect.height + (toRect.height - fromRect.height) * ease;
      flyer.style.left = `${x - w / 2}px`;
      flyer.style.top = `${y - h / 2}px`;
      flyer.style.width = `${w}px`;
      flyer.style.height = `${h}px`;

      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        flyer.remove();
        if (onArrive) onArrive();
      }
    }
    requestAnimationFrame(step);
  }

  function renderMuseRosterList(api) {
    const listEl = $('museRosterList');
    if (!listEl) return;
    const filtered = cachedMuses.filter(a => {
      if (museFilter === 'followed' && !a.followed) return false;
      if (museKeyword.trim()) {
        const kw = museKeyword.trim().toLowerCase();
        return String(a.name || '').toLowerCase().includes(kw) || String(a.originalName || '').toLowerCase().includes(kw);
      }
      return true;
    });

    if (!filtered.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:var(--muted);padding:16px 8px;text-align:center;">没有匹配的人物</div>';
      return;
    }

    listEl.innerHTML = filtered.slice(0, 120).map(a => {
      const aAv = resolveAvatarUrl(a.avatar);
      const aInit = (a.name || '?').slice(0, 1);
      return `
        <button class="muse-roster-item ${a.id === activeMuseId ? 'active' : ''}" data-mid="${a.id}">
          <span class="muse-roster-av">
            ${aAv
              ? `<img src="${api.esc(aAv)}" alt="" loading="lazy" onerror="this.outerHTML='<i>${api.esc(aInit)}</i>'">`
              : `<i>${api.esc(aInit)}</i>`}
          </span>
          <span class="muse-roster-info">
            <span class="muse-roster-name">${api.esc(a.name)}</span>
            <span class="muse-roster-sub">${Number(a.movieCount || 0)} 部作品${a.followed ? ' · ★ 已关注' : ''}</span>
          </span>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('.muse-roster-item').forEach(btn => {
      btn.onclick = () => {
        const nextId = Number(btn.dataset.mid);
        if (nextId === activeMuseId) return;
        const avEl = btn.querySelector('.muse-roster-av');
        const fromRect = avEl ? avEl.getBoundingClientRect() : btn.getBoundingClientRect();
        activeMuseId = nextId;
        listEl.querySelectorAll('.muse-roster-item').forEach(el => el.classList.toggle('active', Number(el.dataset.mid) === activeMuseId));
        api.playNote(440, 0.06, 'triangle', 0.035);
        renderMuseSpotlight(api, fromRect);
      };
    });
  }

  async function renderMuseSpotlight(api, flyFromRect = null) {
    const stageEl = $('museSpotlightStage');
    if (!stageEl) return;
    const cur = cachedMuses.find(a => a.id === activeMuseId) || cachedMuses[0];
    if (!cur) return;

    const av = resolveAvatarUrl(cur.avatar);
    const initial = (cur.name || '?').slice(0, 1);

    // 并行拉取作品集
    const moviesPromise = fetch(`/api/actress/${cur.id}/movies`)
      .then(r => r.json())
      .then(d => (d.code === 0 && Array.isArray(d.data)) ? d.data : [])
      .catch(() => []);

    const movies = await moviesPromise;
    if (cur.id !== activeMuseId) return; // 防止快速连点串台

    const { hero, rest } = pickMasterpiece(movies);
    const mpBadges = hero ? buildHighlights(hero) : [];
    const waitFly = Boolean(flyFromRect);

    stageEl.innerHTML = `
      <!-- 上半区：主角肖像座 B + 啪地打出的头号代表作 C -->
      <section class="muse-stage-top">
        <div class="muse-pedestal">
          <div class="muse-portrait-frame ${cur.followed ? 'followed' : ''} ${waitFly ? 'portrait-waiting' : ''}" id="musePortraitFrame">
            ${av
              ? `<img src="${api.esc(av)}" alt="${api.esc(cur.name)}" onerror="this.outerHTML='<span class=muse-portrait-initial>${api.esc(initial)}</span>'">`
              : `<span class="muse-portrait-initial">${api.esc(initial)}</span>`}
            <span class="muse-follow-crown ${cur.followed ? 'show' : ''}" id="museFollowCrown">★ 特别关注</span>
          </div>
          <h2 class="muse-stage-name">${api.esc(cur.name)}</h2>
          <div class="muse-bio-chips" style="justify-content:center;">
            <span class="meta-chip">馆藏 ${movies.length || cur.movieCount || 0} 部</span>
            ${cur.birthday ? `<span class="meta-chip">${api.esc(cur.birthday)}</span>` : ''}
            ${cur.height ? `<span class="meta-chip">${api.esc(cur.height)} cm</span>` : ''}
          </div>
          <button class="btn-soft ${cur.followed ? 'liked' : ''}" id="museFollowBtn" style="height:36px;padding:0 16px;font-size:12px;margin-top:4px;">
            ${cur.followed ? '★ 已关注' : '☆ 关注缪斯'}
          </button>
        </div>

        ${hero ? `
          <article class="muse-masterpiece-card ${waitFly ? 'mp-pre-slam' : 'mp-slam-in'}" id="museMasterpieceCard">
            <div class="mp-poster-wrap" id="mpPosterWrap">
              ${api.renderPosterImg(hero)}
            </div>
            <div class="mp-body">
              <div class="mp-kicker">SIGNATURE MASTERPIECE · 头号代表作</div>
              <h3 class="mp-title">${api.esc(hero.title || hero.fileName)}</h3>
              <div class="mp-highlights">
                ${mpBadges.map(b => `<span class="mp-badge ${b.cls}">${api.esc(b.text)}</span>`).join('')}
              </div>
              <p class="mp-desc">${api.esc(hero.overview || hero.plot || hero.note || '已为你从馆藏中精选出最具代表性的一部作品，点击即可直接开播或进入剧场细看。')}</p>
              <div class="mp-actions">
                <button class="btn-play" id="mpPlayBtn" style="height:38px;font-size:13px;padding:0 20px;">▶ 立即开播</button>
                <button class="btn-soft" id="mpStageBtn" style="height:38px;font-size:12px;">进剧场细看 →</button>
              </div>
            </div>
          </article>
        ` : '<div class="editorial-empty" style="padding:36px 20px;">暂未关联到本地影片</div>'}
      </section>

      <!-- 下半区：其余作品聚光灯展陈网（充分利用大屏下半区，宽图跨两列，发牌式错峰弹入） -->
      ${rest.length ? `
        <section class="muse-works-section">
          <div class="muse-works-head">
            <span>更多代表作（共 ${rest.length} 部 · 横竖比自动贴合原图）</span>
          </div>
          <div class="muse-works-grid spotlight-gallery" id="museSlotRail">
            ${rest.map((m, idx) => {
              const r = Math.round(Number(m.rating) || 0);
              const sub = [m.avid || '', formatMin(m.duration), m.playCount ? `播 ${m.playCount} 次` : ''].filter(Boolean).join(' · ');
              return `
                <div class="wall-card muse-card-deal" data-mi="${idx}" style="animation-delay:${(waitFly ? 420 : 90) + Math.min(idx * 35, 380)}ms">
                  <div class="wall-poster">
                    ${api.renderPosterImg(m, 'loading="lazy" decoding="async"')}
                    ${r > 0 ? `<span class="wall-rate-pill">★ ${r}</span>` : (m.favorite ? '<span class="wall-rate-pill">♥</span>' : '')}
                    <div class="wall-hover-hud">
                      <button class="wall-quick-play" data-mplay="${idx}" title="立即播放">▶</button>
                      <span class="wall-enter-chip">进舞台 →</span>
                    </div>
                  </div>
                  <div class="wall-name">${api.esc(m.title || m.fileName)}</div>
                  ${sub ? `<div class="wall-meta">${api.esc(sub)}</div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </section>
      ` : ''}
    `;

    // 全量自动横竖比适配（包含头号代表作大卡 + 下方其余作品展陈网）
    if (api.bindAutoOrient) {
      api.bindAutoOrient(stageEl, '.muse-masterpiece-card');
      api.bindAutoOrient(stageEl, '.wall-card');
    }

    // 执行 A → B → C 物理飞跃与「啪」地打出代表作！
    if (waitFly) {
      const targetFrame = $('musePortraitFrame');
      const mpCard = $('museMasterpieceCard');
      if (targetFrame) {
        const toRect = targetFrame.getBoundingClientRect();
        flyAvatarToStage(av, initial, flyFromRect, toRect, () => {
          targetFrame.classList.remove('portrait-waiting');
          targetFrame.classList.add('catch-hit');
          const r = targetFrame.getBoundingClientRect();
          api.spawnBurst(r.left + r.width / 2, r.top + r.height / 2, 24, ['#fff4d6', '#e5c690', '#f7b267'], 5.2);
          api.playNote(587.33, 0.1, 'triangle', 0.05);
          // 落座下一拍：「啪」地把头号代表作打出来！
          if (mpCard) {
            setTimeout(() => {
              mpCard.classList.remove('mp-pre-slam');
              mpCard.classList.add('mp-slam-in');
              const mr = mpCard.getBoundingClientRect();
              api.spawnBurst(mr.left + 32, mr.top + mr.height / 2, 18, ['#fff4d6', '#e5c690'], 4.6);
              api.playNote(220, 0.05, 'square', 0.035);
              api.playNote(783.99, 0.14, 'triangle', 0.05, 0.03);
            }, 95);
          }
        });
      }
    }

    if (hero) {
      const mpPlay = $('mpPlayBtn');
      const mpStage = $('mpStageBtn');
      const mpWrap = $('mpPosterWrap');
      if (mpPlay) mpPlay.onclick = () => api.focusMovieFromToy(hero, true);
      if (mpStage) mpStage.onclick = () => api.focusMovieFromToy(hero, false);
      if (mpWrap) mpWrap.onclick = () => api.focusMovieFromToy(hero, false);
    }

    stageEl.querySelectorAll('.wall-card').forEach(card => {
      card.onclick = e => {
        const pBtn = e.target.closest('.wall-quick-play');
        const m = rest[Number(card.dataset.mi)];
        if (!m) return;
        if (pBtn) {
          e.stopPropagation();
          api.focusMovieFromToy(m, true);
        } else {
          api.focusMovieFromToy(m, false);
        }
      };
    });

    // A + B = C 关注动效：按钮 A 发射金色流星 ★ → 命中肖像框 B 物理回弹 + 点亮金环！
    const followBtn = $('museFollowBtn');
    if (followBtn) {
      followBtn.onclick = async () => {
        const willFollow = !cur.followed;
        const frame = $('musePortraitFrame');
        const crown = $('museFollowCrown');
        if (willFollow && frame && api.launchProjectile) {
          const a = followBtn.getBoundingClientRect();
          const b = frame.getBoundingClientRect();
          api.playNote(523.25, 0.08, 'triangle', 0.045);
          api.launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + b.width / 2, b.top + 24, {
            dur: 0.36,
            glyph: '★',
            color: '#ffe6a3',
            trailColor: '#e5c690',
            burstColors: ['#fff4d6', '#e5c690', '#f7b267'],
            fontSize: 22,
            onHit: () => {
              frame.classList.add('followed');
              frame.classList.remove('catch-hit');
              void frame.offsetWidth;
              frame.classList.add('catch-hit');
              if (crown) crown.classList.add('show');
              api.playNote(659.25, 0.12, 'triangle', 0.055);
              api.playNote(880, 0.2, 'sine', 0.05, 0.06);
            }
          });
        } else {
          api.playNote(330, 0.08, 'sine', 0.035);
          if (frame) frame.classList.remove('followed');
          if (crown) crown.classList.remove('show');
        }

        try {
          const fr = await fetch(`/api/actress/${cur.id}/follow`, { method: 'POST' });
          const fd = await fr.json();
          if (fd.code === 0) {
            cur.followed = fd.data && fd.data.followed ? 1 : 0;
            followBtn.classList.toggle('liked', !!cur.followed);
            followBtn.textContent = cur.followed ? '★ 已关注' : '☆ 关注缪斯';
            renderMuseRosterList(api);
            api.toast(cur.followed ? `★ 已特别关注「${cur.name}」` : `已取消关注「${cur.name}」`);
          }
        } catch (_) {}
      };
    }
  }

  async function renderMuses(focusId = null, focusName = '') {
    const api = getApi();
    const wrap = $('museBody');
    if (!api || !wrap) return;

    if (!cachedMuses.length) {
      wrap.innerHTML = '<div style="padding:48px 0;text-align:center;color:var(--muted);">正在展开缪斯画册…</div>';
    }

    try {
      const r = await fetch('/api/actress');
      const d = await r.json();
      const allList = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];
      cachedMuses = allList.filter(a => Number(a.movieCount || 0) > 0 || a.followed);

      if (!cachedMuses.length) {
        wrap.innerHTML = `
          <div class="editorial-empty">
            <div class="eyebrow-pill">缪斯画册</div>
            <h2>还没有可展示的馆藏人物</h2>
            <p>当作品带有演员/女优元数据后，这里会自动为她们生成专属特辑画册。</p>
          </div>
        `;
        return;
      }

      if (focusId) {
        const hit = cachedMuses.find(a => Number(a.id) === Number(focusId));
        if (hit) { activeMuseId = hit.id; museFilter = 'all'; }
      } else if (focusName) {
        const hit = cachedMuses.find(a => a.name === focusName || (a.name && a.name.includes(focusName)));
        if (hit) { activeMuseId = hit.id; museFilter = 'all'; }
      }

      if (!activeMuseId || !cachedMuses.some(a => a.id === activeMuseId)) {
        activeMuseId = cachedMuses[0].id;
      }

      const followedCount = cachedMuses.filter(a => a.followed).length;

      wrap.innerHTML = `
        <div class="muse-studio-layout">
          <!-- 左栏：固定人物一览侧栏 -->
          <aside class="muse-roster-sidebar">
            <div class="muse-roster-top">
              <div class="muse-filter-pills">
                <button class="muse-f-btn ${museFilter === 'all' ? 'active' : ''}" data-mf="all">全部 (${cachedMuses.length})</button>
                <button class="muse-f-btn ${museFilter === 'followed' ? 'active' : ''}" data-mf="followed">关注 (${followedCount})</button>
              </div>
              <input class="muse-search-input" id="museSearchInput" style="width:100%;" value="${api.esc(museKeyword)}" placeholder="筛选人物姓名…">
            </div>
            <div class="muse-roster-list" id="museRosterList"></div>
          </aside>

          <!-- 右侧：主角特辑舞台（肖像座 + 头号代表作 + 其余作品集） -->
          <main class="muse-spotlight-stage" id="museSpotlightStage"></main>
        </div>
      `;

      wrap.querySelectorAll('.muse-f-btn').forEach(btn => {
        btn.onclick = () => {
          museFilter = btn.dataset.mf;
          wrap.querySelectorAll('.muse-f-btn').forEach(b => b.classList.toggle('active', b.dataset.mf === museFilter));
          api.playNote(493.88, 0.05, 'sine', 0.03);
          renderMuseRosterList(api);
        };
      });

      const sInput = $('museSearchInput');
      if (sInput) {
        let t = null;
        sInput.oninput = e => {
          museKeyword = e.target.value;
          clearTimeout(t);
          t = setTimeout(() => renderMuseRosterList(api), 180);
        };
      }

      renderMuseRosterList(api);
      renderMuseSpotlight(api, null);
    } catch (_) {
      wrap.innerHTML = '<div style="padding:48px 0;text-align:center;color:var(--muted);">读取缪斯画册失败</div>';
    }
  }

  // ===== 5. 视图六：标签星盘 · 组合配方选片台（左抽屉挑标 → 抛物线投进坩埚 B → 聚光灯画廊 C 实时洗牌出片） =====
  let cachedTags = [];
  let selectedTagIds = [];
  let tagMode = 'and'; // and | or
  let tagKeyword = '';

  function renderTagDrawerList(api) {
    const listEl = $('tagDrawerList');
    if (!listEl) return;
    const filtered = cachedTags.filter(t => {
      if (!tagKeyword.trim()) return true;
      return String(t.name || '').toLowerCase().includes(tagKeyword.trim().toLowerCase());
    });
    if (!filtered.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:var(--muted);padding:16px 8px;text-align:center;">没有匹配的标签</div>';
      return;
    }
    const maxCnt = Math.max(1, ...filtered.map(t => Number(t.movieCount || 0)));
    listEl.innerHTML = filtered.slice(0, 140).map(t => {
      const cnt = Number(t.movieCount || 0);
      const picked = selectedTagIds.includes(t.id);
      const hot = cnt / maxCnt > 0.45;
      return `
        <button class="tag-drawer-pill ${picked ? 'picked' : ''} ${hot ? 'hot' : ''}" data-tid="${t.id}" data-tname="${api.esc(t.name)}">
          <span class="td-name"># ${api.esc(t.name)}</span>
          <span class="td-cnt">${cnt}</span>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('.tag-drawer-pill').forEach(btn => {
      btn.onclick = () => {
        const tid = Number(btn.dataset.tid);
        const exists = selectedTagIds.includes(tid);
        if (exists) {
          selectedTagIds = selectedTagIds.filter(x => x !== tid);
          api.playNote(349.23, 0.06, 'sine', 0.03);
          renderTagDrawerList(api);
          renderTagCauldronAndMovies(api, false);
          return;
        }
        selectedTagIds.push(tid);
        renderTagDrawerList(api);

        // A + B = C：标签芯片沿抛物线飞入右侧配方坩埚，命中后触发坩埚回弹与作品洗牌
        const cauldron = $('tagCauldron');
        if (cauldron && api.launchProjectile) {
          const a = btn.getBoundingClientRect();
          const b = cauldron.getBoundingClientRect();
          api.playNote(440 + Math.min(selectedTagIds.length, 5) * 45, 0.07, 'triangle', 0.04);
          api.launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + Math.min(180, b.width / 2), b.top + b.height / 2, {
            dur: 0.32,
            glyph: '#',
            color: '#ffe6a3',
            trailColor: '#e5c690',
            burstColors: ['#fff4d6', '#e5c690', '#9ecbff'],
            fontSize: 20,
            onHit: () => {
              cauldron.classList.remove('cauldron-hit');
              void cauldron.offsetWidth;
              cauldron.classList.add('cauldron-hit');
              api.playNote(659.25, 0.1, 'triangle', 0.045);
              renderTagCauldronAndMovies(api, true);
            }
          });
        } else {
          renderTagCauldronAndMovies(api, true);
        }
      };
    });
  }

  async function renderTagCauldronAndMovies(api, animateDeal = false) {
    const chipsEl = $('tagCauldronChips');
    const resultEl = $('tagResultGrid');
    const countEl = $('tagResultCount');
    if (!chipsEl || !resultEl) return;

    const chosenObjs = selectedTagIds
      .map(id => cachedTags.find(t => t.id === id))
      .filter(Boolean);

    if (!chosenObjs.length) {
      chipsEl.innerHTML = '<span class="cauldron-placeholder">从左侧点选任意标签投入配方坩埚，支持多标签自由叠加筛选…</span>';
      if (countEl) countEl.textContent = '等待投入标签';
      resultEl.innerHTML = `
        <div class="editorial-empty" style="grid-column:1/-1;padding:48px 20px;">
          <div class="eyebrow-pill">标签星盘</div>
          <h2>挑选 1 个或多个标签开始配对</h2>
          <p>支持「同时满足（AND）」精准锁定小众偏好，或切到「满足其一（OR）」大范围漫游。</p>
        </div>
      `;
      return;
    }

    chipsEl.innerHTML = chosenObjs.map(t => `
      <button class="cauldron-chip" data-rm-tid="${t.id}" title="点击移出配方">
        <span># ${api.esc(t.name)}</span>
        <i>×</i>
      </button>
    `).join('');

    chipsEl.querySelectorAll('.cauldron-chip').forEach(btn => {
      btn.onclick = () => {
        const rid = Number(btn.dataset.rmTid);
        selectedTagIds = selectedTagIds.filter(x => x !== rid);
        api.playNote(330, 0.06, 'sine', 0.03);
        renderTagDrawerList(api);
        renderTagCauldronAndMovies(api, false);
      };
    });

    if (countEl) countEl.textContent = '正在配对馆藏…';
    try {
      const r = await fetch('/api/tags/filter/movies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tagIds: selectedTagIds, mode: tagMode })
      });
      const d = await r.json();
      const movies = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];

      if (countEl) countEl.textContent = `命中 ${movies.length} 部作品`;

      if (!movies.length) {
        resultEl.innerHTML = `
          <div class="editorial-empty" style="grid-column:1/-1;padding:44px 20px;">
            <div class="eyebrow-pill">暂无交集</div>
            <h2>当前 ${chosenObjs.length} 个标签没有同时命中的作品</h2>
            <p>可以切到「并集 OR」扩大范围，或点掉其中一个标签试试。</p>
          </div>
        `;
        return;
      }

      const shown = movies.slice(0, 60);
      resultEl.innerHTML = shown.map((m, idx) => {
        const rate = Math.round(Number(m.rating) || 0);
        const sub = [m.avid || '', formatMin(m.duration), m.playCount ? `播 ${m.playCount} 次` : ''].filter(Boolean).join(' · ');
        const dealStyle = animateDeal ? ` style="animation-delay:${Math.min(idx * 30, 360)}ms"` : '';
        return `
          <div class="wall-card ${animateDeal ? 'muse-card-deal' : ''}" data-ti="${idx}"${dealStyle}>
            <div class="wall-poster">
              ${api.renderPosterImg(m, 'loading="lazy" decoding="async"')}
              ${rate > 0 ? `<span class="wall-rate-pill">★ ${rate}</span>` : (m.favorite ? '<span class="wall-rate-pill">♥</span>' : '')}
              <div class="wall-hover-hud">
                <button class="wall-quick-play" data-tplay="${idx}" title="立即播放">▶</button>
                <span class="wall-enter-chip">进舞台 →</span>
              </div>
            </div>
            <div class="wall-name">${api.esc(m.title || m.fileName)}</div>
            ${sub ? `<div class="wall-meta">${api.esc(sub)}</div>` : ''}
          </div>
        `;
      }).join('');

      if (api.bindAutoOrient) api.bindAutoOrient(resultEl, '.wall-card');
      resultEl.querySelectorAll('.wall-card').forEach(card => {
        card.onclick = e => {
          const pBtn = e.target.closest('.wall-quick-play');
          const m = shown[Number(card.dataset.ti)];
          if (!m) return;
          if (pBtn) {
            e.stopPropagation();
            api.focusMovieFromToy(m, true);
          } else {
            api.focusMovieFromToy(m, false);
          }
        };
      });
    } catch (_) {
      if (countEl) countEl.textContent = '筛选失败';
    }
  }

  async function renderTags(initialTagName = '') {
    const api = getApi();
    const wrap = $('tagBody');
    if (!api || !wrap) return;

    if (!cachedTags.length) {
      wrap.innerHTML = '<div style="padding:48px 0;text-align:center;color:var(--muted);">正在展开标签星盘…</div>';
    }

    try {
      const r = await fetch('/api/tags/top?limit=150');
      const d = await r.json();
      cachedTags = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];

      if (!cachedTags.length) {
        wrap.innerHTML = `
          <div class="editorial-empty">
            <div class="eyebrow-pill">标签星盘</div>
            <h2>库内还没有可用标签</h2>
            <p>你可以在主舞台点击「+ 贴标签」为作品贴上第一枚标签。</p>
          </div>
        `;
        return;
      }

      if (initialTagName) {
        const hit = cachedTags.find(t => t.name === initialTagName || String(t.name || '').includes(initialTagName));
        if (hit) selectedTagIds = [hit.id];
      } else if (!selectedTagIds.length) {
        selectedTagIds = [cachedTags[0].id];
      }

      wrap.innerHTML = `
        <div class="muse-studio-layout">
          <!-- 左栏：标签抽屉 -->
          <aside class="muse-roster-sidebar">
            <div class="muse-roster-top">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <strong style="font-size:14px;">标签抽屉</strong>
                <span style="font-size:11px;color:var(--muted);">共 ${cachedTags.length} 枚</span>
              </div>
              <input class="muse-search-input" id="tagSearchInput" style="width:100%;" value="${api.esc(tagKeyword)}" placeholder="筛选标签关键词…">
            </div>
            <div class="muse-roster-list tag-drawer-list" id="tagDrawerList"></div>
          </aside>

          <!-- 右侧：配方坩埚 + 聚光灯作品画廊 -->
          <main class="muse-spotlight-stage">
            <section class="tag-cauldron" id="tagCauldron">
              <div class="tag-cauldron-head">
                <div class="tag-cauldron-title">
                  <span class="eyebrow-pill" style="margin:0;">炼金配方台</span>
                  <strong id="tagResultCount" style="font-size:14px;">准备就绪</strong>
                </div>
                <div class="tag-cauldron-tools">
                  <button class="muse-f-btn ${tagMode === 'and' ? 'active' : ''}" data-tmode="and" title="同时包含所有已选标签">交集 AND</button>
                  <button class="muse-f-btn ${tagMode === 'or' ? 'active' : ''}" data-tmode="or" title="包含任意一个已选标签">并集 OR</button>
                  <button class="muse-f-btn" id="tagClearBtn">清空</button>
                </div>
              </div>
              <div class="tag-cauldron-chips" id="tagCauldronChips"></div>
            </section>

            <section class="wall-grid spotlight-gallery" id="tagResultGrid"></section>
          </main>
        </div>
      `;

      const sInput = $('tagSearchInput');
      if (sInput) {
        let t = null;
        sInput.oninput = e => {
          tagKeyword = e.target.value;
          clearTimeout(t);
          t = setTimeout(() => renderTagDrawerList(api), 160);
        };
      }

      wrap.querySelectorAll('[data-tmode]').forEach(btn => {
        btn.onclick = () => {
          tagMode = btn.dataset.tmode;
          wrap.querySelectorAll('[data-tmode]').forEach(b => b.classList.toggle('active', b.dataset.tmode === tagMode));
          api.playNote(523.25, 0.06, 'sine', 0.03);
          renderTagCauldronAndMovies(api, true);
        };
      });

      const clearBtn = $('tagClearBtn');
      if (clearBtn) {
        clearBtn.onclick = () => {
          selectedTagIds = [];
          api.playNote(330, 0.06, 'sine', 0.03);
          renderTagDrawerList(api);
          renderTagCauldronAndMovies(api, false);
        };
      }

      renderTagDrawerList(api);
      renderTagCauldronAndMovies(api, true);
    } catch (_) {
      wrap.innerHTML = '<div style="padding:48px 0;text-align:center;color:var(--muted);">读取标签星盘失败</div>';
    }
  }

  function initControls() {
    const overlay = $('playlistPickerOverlay');
    if (overlay) {
      overlay.onclick = e => { if (e.target.id === 'playlistPickerOverlay') overlay.classList.remove('open'); };
    }
    const closeBtn = $('closePlPickerBtn');
    if (closeBtn && overlay) closeBtn.onclick = () => overlay.classList.remove('open');
  }

  window.ORIKA_MODULES = {
    openPlaylistPicker,
    renderPlaylists,
    renderStats,
    renderMuses,
    renderTags,
    initControls
  };
})();

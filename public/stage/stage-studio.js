/* ==========================================================================
   ORIKA Stage v19 · 剧场工坊引擎（发现雷达 / 放映室中枢控制台 / 封面工作室 / AI 剧场馆长）
   - 全部替换为定制低饱和线条 SVG 图标（零生硬原生 Emoji）
   - 发现雷达：焦点最新入库头条 + 胶片时间轴脊线 + 真实声呐扫描雷达盘 (A+B=C 因果动效)
   - 影库控制台：放映室中枢仪表盘（旋转胶片健康环 + 分类光束注入扫描 + 暗房检片扫光 + 局域网影院通行证）
   - AI 剧场馆长：右侧悬浮玻璃抽屉 + 单点作品 / 全库馆长双模式切换 + 海报光丝连接动效
   ========================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const api = () => window.ORIKA_STAGE || null;

  const ICONS = {
    clock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
    radar: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6.4-6.4"/></svg>',
    pulse: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 20 9 4 6 12 2 12"/></svg>',
    scan: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V4h3M20 7V4h-3M4 17v3h3M20 17v3h-3"/><line x1="4" y1="12" x2="20" y2="12"/></svg>',
    deep: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
    export: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
    film: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="7" y1="4" x2="7" y2="20"/><line x1="17" y1="4" x2="17" y2="20"/><line x1="2" y1="12" x2="22" y2="12"/></svg>',
    book: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
    spark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9L12 3z"/></svg>',
    globe: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
    tag: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/></svg>',
    compass: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>',
    repair: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
    clean: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
    wifi: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1"/></svg>',
    lock: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    image: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
    link: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>'
  };

  const radarState = {
    tab: 'added', // 'added' | 'releases'
    releaseKind: 'all',
    days: 90,
    scanning: false
  };

  const aiState = {
    mode: 'single', // 'single' | 'global'
    movie: null,
    history: []
  };

  let scanPollTimer = null;

  function formatDateDay(ts) {
    if (!ts) return '未知日期';
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return String(ts).slice(0, 10);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // =========================================================================
  // 视图七：发现雷达（焦点最新入库 + 胶片时间轴 + 声呐扫描雷达盘）
  // =========================================================================
  async function renderRadar() {
    const body = $('radarBody');
    const S = api();
    if (!body || !S) return;

    body.innerHTML = `
      <div class="studio-header">
        <div>
          <div class="eyebrow-pill">DISCOVERY RADAR · 影库声呐雷达</div>
          <h2 class="studio-title">入库胶片轴与新作信号监视</h2>
        </div>
        <div class="studio-tab-bar">
          <button class="studio-tab ${radarState.tab === 'added' ? 'active' : ''}" id="radarTabAdded">${ICONS.clock}<span>最近入库时间轴</span></button>
          <button class="studio-tab ${radarState.tab === 'releases' ? 'active' : ''}" id="radarTabReleases">${ICONS.radar}<span>关注新作追踪</span></button>
          <button class="radar-ping-btn ${radarState.scanning ? 'sweeping' : ''}" id="radarCheckNowBtn">${ICONS.pulse}<span>${radarState.scanning ? '声呐巡检中…' : '立即巡检新作'}</span></button>
        </div>
      </div>
      <div id="radarContent"><div class="studio-loading">正在校准雷达信号…</div></div>
    `;

    $('radarTabAdded').onclick = () => {
      radarState.tab = 'added';
      S.playNote(493.88, 0.05, 'sine', 0.025);
      renderRadar();
    };
    $('radarTabReleases').onclick = () => {
      radarState.tab = 'releases';
      S.playNote(587.33, 0.05, 'sine', 0.025);
      renderRadar();
    };
    $('radarCheckNowBtn').onclick = async () => {
      const btn = $('radarCheckNowBtn');
      radarState.scanning = true;
      btn.disabled = true;
      btn.classList.add('sweeping');
      btn.innerHTML = `${ICONS.pulse}<span>声呐巡检中…</span>`;

      // A+B=C 因果反馈：触发声呐冲击波扩散
      const dome = $('radarSonarDome');
      if (dome) {
        dome.classList.add('active-sweep');
        const wave = document.createElement('span');
        wave.className = 'sonar-shockwave';
        dome.appendChild(wave);
        setTimeout(() => wave.remove(), 1400);
      }
      const rect = btn.getBoundingClientRect();
      S.spawnBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 16, ['#e5c690', '#9ecbff', '#fff4d6'], 4.2);
      S.playNote(523.25, 0.08, 'triangle', 0.04);
      S.playNote(783.99, 0.14, 'sine', 0.035, 0.09);

      try {
        const r = await fetch('/api/new-release/check', { method: 'POST' });
        const d = await r.json();
        S.toast(d.msg || '声呐已发射 · 后台正在巡检关注新作');
        if (radarState.tab === 'releases') setTimeout(loadReleasesTab, 1300);
      } catch (_) {
        S.toast('触发巡检失败');
      } finally {
        setTimeout(() => {
          radarState.scanning = false;
          if ($('radarCheckNowBtn')) {
            $('radarCheckNowBtn').disabled = false;
            $('radarCheckNowBtn').classList.remove('sweeping');
            $('radarCheckNowBtn').innerHTML = `${ICONS.pulse}<span>立即巡检新作</span>`;
          }
          if ($('radarSonarDome')) $('radarSonarDome').classList.remove('active-sweep');
        }, 1400);
      }
    };

    if (radarState.tab === 'added') await loadAddedTimelineTab();
    else await loadReleasesTab();
  }

  async function loadAddedTimelineTab() {
    const box = $('radarContent');
    const S = api();
    if (!box || !S) return;
    try {
      const r = await fetch(`/api/movie/added-timeline?days=${radarState.days}&limit=90`);
      const d = await r.json();
      const raw = d.code === 0 ? (Array.isArray(d.data) ? d.data : (d.data && Array.isArray(d.data.items) ? d.data.items : [])) : [];

      const rangeBar = `
        <div class="radar-subfilters">
          ${[
            [7, '近 7 天'],
            [30, '近 30 天'],
            [90, '近 90 天'],
            [365, '近一年']
          ].map(([days, lbl]) => `
            <button class="wall-tool-btn ${radarState.days === days ? 'active' : ''}" data-rdays="${days}">${lbl}</button>
          `).join('')}
          <span style="margin-left:auto;font-size:12px;color:var(--muted);">已捕获 ${raw.length} 部新入库作品</span>
        </div>
      `;

      if (!raw.length) {
        box.innerHTML = `${rangeBar}<div class="studio-empty">最近 ${radarState.days} 天暂无新入库作品，可前往「控制台」执行一次快速扫描。</div>`;
        box.querySelectorAll('[data-rdays]').forEach(b => {
          b.onclick = () => { radarState.days = Number(b.dataset.rdays); loadAddedTimelineTab(); };
        });
        return;
      }

      const hero = raw[0];
      const groups = new Map();
      raw.forEach(m => {
        const day = formatDateDay(m.addedTime || m.createdAt);
        if (!groups.has(day)) groups.set(day, []);
        groups.get(day).push(m);
      });
      const dayList = [...groups.entries()].slice(0, 20);

      box.innerHTML = `
        ${rangeBar}
        <div class="radar-hero-spotlight" data-mid="${hero.id}">
          <div class="radar-hero-art">${S.renderPosterImg(hero, 'decoding="async"')}</div>
          <div class="radar-hero-meta">
            <div class="eyebrow-pill">LATEST ARRIVAL · 最新入库头条 · ${S.esc(formatDateDay(hero.addedTime || hero.createdAt))}</div>
            <h3>${S.esc(hero.title || hero.fileName)}</h3>
            <p>${S.esc(hero.overview || hero.plot || hero.fileName || '')}</p>
            <div class="radar-hero-acts">
              <button class="btn-play" id="radarHeroStageBtn" style="height:36px;font-size:12px;padding:0 18px;">送上主舞台</button>
              <button class="btn-soft" id="radarHeroPlayBtn" style="height:36px;font-size:12px;">▶ 立即播放</button>
            </div>
          </div>
        </div>

        <div class="radar-timeline">
          ${dayList.map(([day, items], gIdx) => `
            <div class="timeline-day-block timeline-in" style="animation-delay:${Math.min(gIdx * 55, 320)}ms">
              <div class="timeline-day-head">
                <span class="timeline-dot"></span>
                <strong>${S.esc(day)}</strong>
                <span class="timeline-cnt">入库 ${items.length} 部</span>
              </div>
              <div class="timeline-day-grid spotlight-gallery">
                ${items.map((m, idx) => `
                  <div class="wall-card" data-mid="${m.id}" style="animation-delay:${Math.min(idx * 25, 220)}ms">
                    <div class="wall-poster">
                      ${S.renderPosterImg(m, 'loading="lazy" decoding="async"')}
                      <div class="wall-hover-hud">
                        <span class="wall-enter-chip">进舞台 →</span>
                      </div>
                    </div>
                    <div class="wall-name">${S.esc(m.title || m.fileName)}</div>
                    <div class="wall-meta">${S.esc(m.avid || m.type || '')}</div>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      `;

      box.querySelectorAll('[data-rdays]').forEach(b => {
        b.onclick = () => {
          radarState.days = Number(b.dataset.rdays);
          S.playNote(523.25, 0.05, 'sine', 0.025);
          loadAddedTimelineTab();
        };
      });
      S.bindAutoOrient(box, '.wall-card');
      const byId = new Map(raw.map(m => [String(m.id), m]));
      if ($('radarHeroStageBtn')) $('radarHeroStageBtn').onclick = () => S.focusMovieFromToy(hero, false);
      if ($('radarHeroPlayBtn')) $('radarHeroPlayBtn').onclick = () => S.focusMovieFromToy(hero, true);
      box.querySelectorAll('.wall-card').forEach(card => {
        card.onclick = () => {
          const m = byId.get(card.dataset.mid);
          if (m) S.focusMovieFromToy(m, false);
        };
      });
    } catch (_) {
      box.innerHTML = '<div class="studio-empty">读取入库时间轴失败</div>';
    }
  }

  async function loadReleasesTab() {
    const box = $('radarContent');
    const S = api();
    if (!box || !S) return;
    try {
      const [tlRes, stRes] = await Promise.all([
        fetch(`/api/new-release/timeline?kind=${encodeURIComponent(radarState.releaseKind)}&days=90&limit=120`).then(r => r.json()).catch(() => null),
        fetch('/api/new-release/status').then(r => r.json()).catch(() => null)
      ]);
      const groups = (tlRes && tlRes.code === 0 && tlRes.data && Array.isArray(tlRes.data.groups)) ? tlRes.data.groups : [];
      const total = (tlRes && tlRes.code === 0 && tlRes.data) ? Number(tlRes.data.total || 0) : 0;
      const st = (stRes && stRes.code === 0 && stRes.data) || {};

      const radarDomeHtml = `
        <div class="radar-sonar-banner">
          <div class="radar-sonar-dome ${radarState.scanning ? 'active-sweep' : ''}" id="radarSonarDome">
            <span class="sonar-ring r1"></span>
            <span class="sonar-ring r2"></span>
            <span class="sonar-ring r3"></span>
            <span class="sonar-sweep-hand"></span>
            <span class="sonar-core-dot"></span>
          </div>
          <div class="radar-sonar-info">
            <div class="eyebrow-pill">SONAR TRACKER · 声呐监视中枢</div>
            <h3>近 90 天捕获 ${total} 条关注新作动态</h3>
            <p>${(st.lastCheckAt || (st.movie && st.movie.lastCheckAt) || (st.comic && st.comic.lastCheckAt)) ? `上次巡检：${S.esc(formatDateDay(st.lastCheckAt || (st.movie && st.movie.lastCheckAt) || (st.comic && st.comic.lastCheckAt)))}` : '在「缪斯」关注常看演员后，雷达将自动监视最新发行情报，点击右上角「立即巡检新作」可即时发射声呐。'}</p>
          </div>
          <div class="radar-subfilters" style="margin:0;">
            ${[
              ['all', '全部追踪'],
              ['jav', '关注女优'],
              ['comic', '漫画更新'],
              ['novel', '轻小说更新']
            ].map(([k, lbl]) => `
              <button class="wall-tool-btn ${radarState.releaseKind === k ? 'active' : ''}" data-rkind="${k}">${lbl}</button>
            `).join('')}
          </div>
        </div>
      `;

      if (!groups.length) {
        box.innerHTML = `${radarDomeHtml}<div class="studio-empty">当前筛选下暂无新作追踪信号。点击右上角「立即巡检新作」发射声呐，或前往「缪斯」关注常看人物。</div>`;
      } else {
        box.innerHTML = `${radarDomeHtml}
          <div class="radar-timeline">
            ${groups.slice(0, 20).map((g, gi) => {
              const items = Array.isArray(g.items) ? g.items : [];
              return `
                <div class="timeline-day-block timeline-in" style="animation-delay:${Math.min(gi * 55, 320)}ms">
                  <div class="timeline-day-head">
                    <span class="timeline-dot"></span>
                    <strong>${S.esc(g.date || g.day || '近期')}</strong>
                    <span class="timeline-cnt">${items.length} 条信号</span>
                  </div>
                  <div class="release-cards-grid">
                    ${items.map((it, ii) => {
                      const cover = it.coverUrl || it.posterUrl || (it.id ? `/api/new-release/cover/${it.id}` : '');
                      return `
                        <div class="release-card" data-q="${S.esc(it.avid || it.title || '')}" style="animation-delay:${Math.min(ii * 35, 240)}ms">
                          <div class="release-cover">
                            ${cover ? `<img src="${S.esc(cover)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=poster-fallback>${S.esc(it.avid || '新作')}</div>'">` : `<div class="poster-fallback">${S.esc(it.avid || '新作')}</div>`}
                          </div>
                          <div class="release-info">
                            <div class="release-tag">${S.esc(it.actressName || it.source || it.type || '新作信号')}</div>
                            <strong>${S.esc(it.title || it.message || '未命名新作')}</strong>
                            ${it.avid ? `<span class="release-avid">${S.esc(it.avid)}</span>` : ''}
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      box.querySelectorAll('[data-rkind]').forEach(btn => {
        btn.onclick = () => { radarState.releaseKind = btn.dataset.rkind; loadReleasesTab(); };
      });
      box.querySelectorAll('.release-card').forEach(card => {
        card.onclick = () => {
          const q = card.dataset.q;
          if (q) S.openSearchWithQuery(q);
        };
      });
    } catch (_) {
      box.innerHTML = '<div class="studio-empty">读取新作雷达失败</div>';
    }
  }

  // =========================================================================
  // 视图八：影库控制台（ORIKA 放映室中枢 · 旋转胶片健康环 + 光束扫描 + 暗房体检 + 影院通行证）
  // =========================================================================
  async function renderConsole() {
    const body = $('consoleBody');
    const S = api();
    if (!body || !S) return;

    body.innerHTML = `
      <div class="studio-header">
        <div>
          <div class="eyebrow-pill">PROJECTION VAULT · 放映室中枢控制台</div>
          <h2 class="studio-title">扫描调度、暗房封面体检与影院通行证</h2>
        </div>
        <div class="studio-tab-bar">
          <button class="btn-play" id="conQuickScanBtn" style="height:36px;font-size:12px;padding:0 18px;gap:6px;">${ICONS.scan}<span>快速增量扫描</span></button>
          <button class="wall-tool-btn" id="conFullScanBtn">${ICONS.deep}<span>全量深度扫描</span></button>
          <button class="wall-tool-btn" id="conExportNfoBtn">${ICONS.export}<span>导出 NFO</span></button>
        </div>
      </div>

      <!-- 焦点顶层：放映室中枢仪表盘（左：动态胶片健康环 / 右：分类定向扫描光束开关台） -->
      <section class="vault-hero-deck">
        <div class="vault-reel-chamber" id="vaultReelChamber">
          <div class="vault-reel-ring" id="vaultReelRing">
            <svg class="vault-reel-svg" viewBox="0 0 140 140">
              <circle class="reel-track" cx="70" cy="70" r="56"/>
              <circle class="reel-progress" id="vaultHealthArc" cx="70" cy="70" r="56" stroke-dasharray="352" stroke-dashoffset="35"/>
              <circle class="reel-hub" cx="70" cy="70" r="16"/>
              <circle class="reel-hole" cx="70" cy="36" r="6"/>
              <circle class="reel-hole" cx="100" cy="54" r="6"/>
              <circle class="reel-hole" cx="100" cy="86" r="6"/>
              <circle class="reel-hole" cx="70" cy="104" r="6"/>
              <circle class="reel-hole" cx="40" cy="86" r="6"/>
              <circle class="reel-hole" cx="40" cy="54" r="6"/>
            </svg>
            <div class="vault-reel-center">
              <strong id="vaultTotalNum">--</strong>
              <span>库藏总数</span>
            </div>
          </div>
          <div class="vault-telemetry">
            <div class="vault-status-pill" id="consoleScanBanner">
              <span class="scan-pulse-dot" id="scanPulseDot"></span>
              <span id="scanStatusText">放映室引擎待命中 · 随时可注入分类扫描光束</span>
            </div>
            <div class="vault-kpi-strip" id="vaultKpiStrip">
              <div class="vault-kpi"><span>封面完整度</span><strong id="kpiHealthPct">--%</strong></div>
              <div class="vault-kpi"><span>缓存体积</span><strong id="kpiCacheSize">--</strong></div>
              <div class="vault-kpi"><span>待修复失败</span><strong id="kpiFailCount">--</strong></div>
            </div>
          </div>
        </div>

        <div class="vault-switchboard">
          <div class="vault-panel-head">
            <strong>分类定向扫描舱</strong>
            <span>点击任一分类向中枢胶片环发射扫描光束</span>
          </div>
          <div class="cat-scan-grid">
            ${[
              ['movie', '影片库', ICONS.film],
              ['cartoon', '番剧库', ICONS.spark],
              ['film', '电影库', ICONS.film],
              ['comic', '漫画库', ICONS.book],
              ['novel', '小说库', ICONS.book],
              ['anime', '里番库', ICONS.radar]
            ].map(([cat, lbl, ic]) => `
              <button class="cat-scan-pill" data-scan-cat="${cat}">
                <span class="cat-scan-ic">${ic}</span>
                <span>${lbl}</span>
                <span class="cat-scan-go">扫描 →</span>
              </button>
            `).join('')}
          </div>
        </div>
      </section>

      <!-- 中层双舱：暗房封面体检台 + 失败队列修复轨 -->
      <div class="vault-mid-split">
        <section class="vault-darkroom-card" id="vaultDarkroomCard">
          <div class="darkroom-scanline" id="darkroomScanline"></div>
          <div class="vault-panel-head">
            <strong>暗房封面体检与缓存清理</strong>
            <span class="console-badge" id="posterHealthBadge">检测中</span>
          </div>
          <div class="console-metrics-box" id="posterHealthBox">正在扫描本地封面缓存与完整性…</div>
          <div class="console-actions-row">
            <button class="btn-play" id="conRepairPosterBtn" style="height:34px;font-size:12px;padding:0 16px;gap:6px;">${ICONS.repair}<span>一键补全修复</span></button>
            <button class="wall-tool-btn" id="conGcPosterBtn">${ICONS.clean}<span>清理孤立缓存</span></button>
          </div>
        </section>

        <section class="vault-rescue-card" id="vaultRescueCard">
          <div class="vault-panel-head">
            <strong>刮削失败修复轨</strong>
            <button class="wall-tool-btn" id="conRetryFailBtn" style="height:30px;padding:0 12px;">${ICONS.pulse}<span>全部重试</span></button>
          </div>
          <div class="console-list" id="consoleFailuresBox">正在读取刮削日志…</div>
        </section>
      </div>

      <!-- 底层通栏：局域网影院通行证（金属票根风格） + 扫描根目录索引 -->
      <section class="lan-boarding-pass">
        <div class="pass-left">
          <div class="pass-eyebrow">${ICONS.wifi}<span>LAN CINEMA PASS · 局域网影院通行证</span></div>
          <div class="pass-url" id="consoleLanUrl">http://localhost:3000/stage.html</div>
          <div class="pass-sub">同一 Wi-Fi 下手机、平板或电视浏览器输入此地址即可同步进入 ORIKA 沉浸剧场</div>
          <div class="pass-actions">
            <button class="btn-play" id="conCopyLanBtn" style="height:34px;font-size:12px;padding:0 18px;">复制通行地址</button>
            <a class="wall-tool-btn" href="connect.html" target="_blank" style="text-decoration:none;">扫码配对页 →</a>
          </div>
        </div>
        <div class="pass-divider"></div>
        <div class="pass-right">
          <div class="vault-panel-head" style="margin-bottom:8px;">
            <strong>已挂载片库目录</strong>
            <span>本地数据源</span>
          </div>
          <div class="folder-chips" id="consoleFoldersBox">正在读取目录配置…</div>
        </div>
      </section>
    `;

    const fireBeamToReel = (fromEl, color = '#e5c690') => {
      const reel = $('vaultReelRing');
      if (!fromEl || !reel || !S.launchProjectile) return;
      const a = fromEl.getBoundingClientRect();
      const b = reel.getBoundingClientRect();
      S.launchProjectile(a.left + a.width / 2, a.top + a.height / 2, b.left + b.width / 2, b.top + b.height / 2, {
        dur: 0.34,
        glyph: '✦',
        color,
        trailColor: color,
        burstColors: ['#fff4d6', color, '#9ecbff'],
        fontSize: 16,
        onHit: () => {
          reel.classList.add('spinning');
          S.playNote(659.25, 0.12, 'triangle', 0.045);
        }
      });
    };

    const startScan = async (endpoint, payload = null, label = '扫描', triggerEl = null) => {
      S.playNote(523.25, 0.08, 'triangle', 0.04);
      if (triggerEl) fireBeamToReel(triggerEl);
      try {
        const opts = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
        if (payload) opts.body = JSON.stringify(payload);
        const r = await fetch(endpoint, opts);
        const d = await r.json();
        S.toast(d.msg || `已启动${label}`);
        pollScanStatus();
      } catch (_) {
        S.toast(`启动${label}失败`);
      }
    };

    $('conQuickScanBtn').onclick = () => startScan('/api/scanner/quick', {}, '快速增量扫描', $('conQuickScanBtn'));
    $('conFullScanBtn').onclick = () => startScan('/api/scanner/start', {}, '全量深度扫描', $('conFullScanBtn'));
    $('conExportNfoBtn').onclick = async () => {
      S.playNote(587.33, 0.07, 'sine', 0.03);
      try {
        const r = await fetch('/api/scanner/export-nfo', { method: 'POST' });
        const d = await r.json();
        S.toast(d.msg || '已触发 NFO 元数据批量导出');
      } catch (_) { S.toast('导出 NFO 失败'); }
    };

    body.querySelectorAll('[data-scan-cat]').forEach(btn => {
      const cat = btn.dataset.scanCat;
      btn.onclick = () => startScan(`/api/scanner/${encodeURIComponent(cat)}`, {}, `${btn.textContent.replace('扫描 →', '').trim()}扫描`, btn);
    });

    $('conRepairPosterBtn').onclick = async () => {
      const card = $('vaultDarkroomCard');
      if (card) {
        card.classList.remove('darkroom-sweeping');
        void card.offsetWidth;
        card.classList.add('darkroom-sweeping');
      }
      S.playNote(523.25, 0.09, 'triangle', 0.04);
      S.toast('暗房检片扫光启动 · 正在补全缺失封面…');
      try {
        const r = await fetch('/api/movie/poster-health/repair', { method: 'POST' });
        const d = await r.json();
        S.toast(d.msg || '封面补全任务已启动');
        setTimeout(() => {
          if (card) card.classList.remove('darkroom-sweeping');
          loadConsoleTelemetry();
        }, 2000);
      } catch (_) { S.toast('触发封面修复失败'); }
    };

    $('conGcPosterBtn').onclick = async () => {
      const box = $('posterHealthBox');
      if (box) {
        box.classList.remove('gc-vacuum');
        void box.offsetWidth;
        box.classList.add('gc-vacuum');
      }
      S.playNote(392, 0.09, 'sine', 0.04);
      try {
        const r = await fetch('/api/maintenance/poster-gc', { method: 'POST' });
        const d = await r.json();
        S.toast(d.msg || '孤立缓存碎片已坍缩清理');
        setTimeout(() => {
          if (box) box.classList.remove('gc-vacuum');
          loadConsoleTelemetry();
        }, 700);
      } catch (_) { S.toast('清理孤立缓存失败'); }
    };

    $('conRetryFailBtn').onclick = async () => {
      const rows = body.querySelectorAll('.failure-row');
      rows.forEach((row, i) => {
        row.style.animationDelay = `${i * 45}ms`;
        row.classList.add('retry-lift');
      });
      S.playNote(659.25, 0.08, 'triangle', 0.04);
      try {
        const r = await fetch('/api/scanner/rescrape-failed', { method: 'POST' });
        const d = await r.json();
        S.toast(d.msg || '已重新拉起全部刮削失败项');
        setTimeout(loadConsoleTelemetry, 1400);
      } catch (_) { S.toast('重试失败'); }
    };

    $('conCopyLanBtn').onclick = () => {
      const url = $('consoleLanUrl') ? $('consoleLanUrl').textContent.trim() : location.href;
      const btn = $('conCopyLanBtn');
      const rect = btn.getBoundingClientRect();
      S.spawnBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 16, ['#e5c690', '#9cd4a5', '#fff4d6'], 4.5);
      S.playNote(783.99, 0.09, 'triangle', 0.04);
      if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => S.toast('通行证地址已复制，发给手机即可访问')).catch(() => S.toast(url));
      else S.toast(url);
    };

    loadConsoleTelemetry();
    pollScanStatus();
  }

  async function pollScanStatus() {
    clearTimeout(scanPollTimer);
    try {
      const r = await fetch('/api/scanner/status');
      const d = await r.json();
      const st = d.data || d || {};
      const running = !!(st.isScanning || st.running || st.scanning);
      const dot = $('scanPulseDot');
      const txt = $('scanStatusText');
      const reel = $('vaultReelRing');
      if (dot) dot.classList.toggle('running', running);
      if (reel) reel.classList.toggle('spinning', running);
      if (txt) {
        txt.textContent = running
          ? `光束扫描运行中 · ${st.current || st.progressText || st.message || '正在解析本地媒体与元数据…'}`
          : '放映室引擎待命中 · 随时可注入分类扫描光束';
      }
      if (running) scanPollTimer = setTimeout(pollScanStatus, 2000);
    } catch (_) {}
  }

  function loadConsoleTelemetry() {
    const S = api();
    if (!S) return;

    Promise.all([
      fetch('/api/stats/overview').then(r => r.json()).catch(() => null),
      fetch('/api/movie/poster-health').then(r => r.json()).catch(() => null),
      fetch('/api/maintenance/poster-cache').then(r => r.json()).catch(() => null)
    ]).then(([ovRes, phRes, pcRes]) => {
      const ov = (ovRes && ovRes.code === 0 && ovRes.data) || {};
      const ph = (phRes && phRes.code === 0 && phRes.data) || {};
      const pc = (pcRes && pcRes.code === 0 && pcRes.data) || {};

      const total = Number(ov.totalMovies || ph.total || ph.totalMovies || pc.referenced || S.getItems().length || 0);
      if ($('vaultTotalNum')) $('vaultTotalNum').textContent = total ? total.toLocaleString() : '--';

      const missing = Number(ph.missingCount ?? (Array.isArray(ph.missing) ? ph.missing.length : ph.missing) ?? pc.missingCount ?? 0);
      const dupGroups = Number(ph.dupGroupsCount ?? (Array.isArray(ph.duplicateGroups) ? ph.duplicateGroups.length : 0) ?? 0);
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(((total - missing) / total) * 100))) : 100;
      if ($('kpiHealthPct')) $('kpiHealthPct').textContent = `${pct}%`;
      if ($('vaultHealthArc')) {
        const dashOffset = Math.round(352 * (1 - pct / 100));
        $('vaultHealthArc').setAttribute('stroke-dashoffset', String(dashOffset));
      }
      const badge = $('posterHealthBadge');
      if (badge) badge.textContent = missing > 0 ? `缺 ${missing} 张` : '健康完好';
      const orphanCount = Number(pc.orphanCount || 0);
      const orphanHuman = pc.orphanHuman || (pc.orphanBytes ? `${(pc.orphanBytes / 1048576).toFixed(1)} MB` : '');
      const box = $('posterHealthBox');
      if (box) {
        box.innerHTML = `共检测 <b>${total.toLocaleString()}</b> 部作品 · 完整度 <b>${pct}%</b> · 缺失封面 <b>${missing}</b> 张${dupGroups ? ` · 重复组 <b>${dupGroups}</b>` : ''}${orphanCount ? `<br><span style="color:var(--muted);font-size:12px;">检测到 ${orphanCount.toLocaleString()} 个孤立缓存文件（可释放 ${S.esc(orphanHuman || '空间')}）</span>` : ''}`;
      }
      const cacheLabel = pc.totalHuman || (pc.totalBytes ? `${(pc.totalBytes / 1048576).toFixed(1)} MB` : '已优化');
      if ($('kpiCacheSize')) $('kpiCacheSize').textContent = cacheLabel;
    }).catch(() => {});

    fetch('/api/config/lan-info').then(r => r.json()).then(d => {
      const info = (d && d.code === 0 && d.data) || d || {};
      if (info.url) {
        if ($('consoleLanUrl')) $('consoleLanUrl').textContent = `${String(info.url).replace(/\/$/, '')}/stage.html`;
        return;
      }
      const ips = info.ips || info.addresses || (info.ip ? [info.ip] : []);
      const port = info.port || location.port || '3000';
      const firstIp = typeof ips[0] === 'string' ? ips[0] : (ips[0] && (ips[0].ip || ips[0].address));
      if ($('consoleLanUrl')) $('consoleLanUrl').textContent = firstIp ? `http://${firstIp}:${port}/stage.html` : `${location.origin}/stage.html`;
    }).catch(() => {});

    fetch('/api/config/all-folders').then(r => r.json()).then(d => {
      const el = $('consoleFoldersBox');
      if (!el) return;
      const raw = (d && d.code === 0 && d.data) || {};
      const catNames = { movie: '影片', anime: '里番', comic: '漫画', novel: '小说', film: '电影', cartoon: '番剧' };
      const chips = [];
      Object.entries(raw).forEach(([cat, arr]) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
          const p = typeof item === 'string' ? item : (item && (item.path || item.dir || item.folder));
          if (p) chips.push(`<span class="folder-chip"><b>${catNames[cat] || cat}</b> · ${S.esc(p)}</span>`);
        });
      });
      el.innerHTML = chips.length ? chips.join('') : '<span style="font-size:12px;color:var(--muted);">暂未配置扫描目录</span>';
    }).catch(() => {});

    fetch('/api/scanner/failures').then(r => r.json()).then(d => {
      const el = $('consoleFailuresBox');
      if (!el) return;
      const list = Array.isArray(d.data) ? d.data : (d.data && Array.isArray(d.data.items) ? d.data.items : []);
      if ($('kpiFailCount')) $('kpiFailCount').textContent = String(list.length);
      if (!list.length) {
        el.innerHTML = '<div style="font-size:13px;color:var(--muted);padding:10px 0;">当前片库无刮削失败记录，元数据状态非常健康。</div>';
        return;
      }
      el.innerHTML = list.slice(0, 16).map(item => `
        <div class="failure-row" data-q="${S.esc(item.avid || item.fileName || item.title || '')}">
          <div class="failure-name">${S.esc(item.title || item.fileName || '未知文件')}</div>
          <div class="failure-reason">${S.esc(item.reason || item.error || '未命中元数据')}</div>
        </div>
      `).join('');
      el.querySelectorAll('.failure-row').forEach(row => {
        row.onclick = () => { if (row.dataset.q) S.openSearchWithQuery(row.dataset.q); };
      });
    }).catch(() => {});
  }

  // =========================================================================
  // 封面工作室（在线搜图 + 视频/书页抽帧 + URL 换图 + 锁定防覆写）
  // =========================================================================
  async function openCoverStudio(movie) {
    const S = api();
    const overlay = $('coverStudioOverlay');
    const body = $('coverStudioBody');
    if (!S || !overlay || !body || !movie) return;

    $('coverStudioTitle').textContent = `封面工作室 · ${movie.title || movie.fileName}`;
    body.innerHTML = `
      <div class="cover-studio-tabs">
        <button class="wall-tool-btn active" id="csTabSearch">${ICONS.globe}<span>在线搜封面</span></button>
        <button class="wall-tool-btn" id="csTabFrames">${ICONS.image}<span>视频 / 内容抽帧</span></button>
        <button class="wall-tool-btn" id="csTabUrl">${ICONS.link}<span>自定义链接</span></button>
        <button class="wall-tool-btn" id="csLockBtn" style="margin-left:auto;">${ICONS.lock}<span>锁定当前封面</span></button>
      </div>
      <div id="coverStudioGrid" class="cover-candidates-grid"><div class="studio-loading">正在检索候选封面…</div></div>
    `;
    overlay.classList.add('open');

    const applyPoster = async (url, cardEl) => {
      const fromRect = cardEl ? cardEl.getBoundingClientRect() : null;
      S.playNote(523.25, 0.08, 'triangle', 0.04);
      try {
        const r = await fetch(`/api/movie/${movie.id}/change-poster`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ posterUrl: url })
        });
        const d = await r.json();
        if (d.code !== 0) { S.toast(d.msg || '更换封面失败'); return; }
        const dr = await fetch(`/api/movie/${movie.id}`).then(x => x.json()).catch(() => null);
        if (dr && dr.code === 0 && dr.data) Object.assign(movie, dr.data);
        overlay.classList.remove('open');

        const box = $('stagePosterBox');
        if (fromRect && box && S.launchProjectile) {
          const b = box.getBoundingClientRect();
          S.launchProjectile(fromRect.left + fromRect.width / 2, fromRect.top + fromRect.height / 2, b.left + b.width / 2, b.top + b.height / 2, {
            dur: 0.34,
            glyph: '✦',
            color: '#ffe6a3',
            trailColor: '#e5c690',
            burstColors: ['#fff4d6', '#e5c690', '#9ecbff'],
            fontSize: 20,
            onHit: () => {
              box.classList.remove('catch-hit');
              void box.offsetWidth;
              box.classList.add('catch-hit');
              S.playNote(783.99, 0.14, 'triangle', 0.05);
            }
          });
        }
        if (S.refreshHero) S.refreshHero();
        S.toast('封面已更新并贴合主舞台');
      } catch (_) { S.toast('更换封面失败'); }
    };

    const loadSearch = async () => {
      const g = $('coverStudioGrid');
      g.innerHTML = '<div class="studio-loading">正在联网搜索高清海报…</div>';
      try {
        const r = await fetch(`/api/movie/${movie.id}/search-posters`);
        const d = await r.json();
        const list = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];
        if (!list.length) {
          g.innerHTML = '<div class="studio-empty">未搜到在线候选图，可切换「视频/内容抽帧」或粘贴图片链接。</div>';
          return;
        }
        g.innerHTML = list.slice(0, 12).map((item, i) => {
          const url = typeof item === 'string' ? item : (item.url || item.posterUrl || item.thumb || '');
          const preview = /^https?:\/\//i.test(url) ? `/api/movie/poster/proxy?url=${encodeURIComponent(url)}` : url;
          return `
            <button class="cover-cand-card" data-url="${S.esc(url)}" data-i="${i}">
              <img src="${S.esc(preview)}" alt="" loading="lazy">
              <span class="cover-cand-badge">${S.esc(item.source || `候选 ${i + 1}`)}</span>
            </button>
          `;
        }).join('');
        g.querySelectorAll('.cover-cand-card').forEach(c => { c.onclick = () => applyPoster(c.dataset.url, c); });
      } catch (_) { g.innerHTML = '<div class="studio-empty">搜图请求失败</div>'; }
    };

    const loadFrames = async () => {
      const g = $('coverStudioGrid');
      g.innerHTML = '<div class="studio-loading">正在从本地媒体提取关键帧…</div>';
      try {
        const r = await fetch(`/api/movie/${movie.id}/frame-candidates`);
        const d = await r.json();
        const list = (d.code === 0 && Array.isArray(d.data)) ? d.data : [];
        if (!list.length) { g.innerHTML = '<div class="studio-empty">未提取到可用帧候选（可能文件暂不可访问）。</div>'; return; }
        g.innerHTML = list.map((item, i) => {
          const url = typeof item === 'string' ? item : (item.url || item.dataUrl || item.path || '');
          return `<button class="cover-cand-card" data-url="${S.esc(url)}"><img src="${S.esc(url)}" alt="" loading="lazy"><span class="cover-cand-badge">${S.esc(item.label || `关键帧 ${i + 1}`)}</span></button>`;
        }).join('');
        g.querySelectorAll('.cover-cand-card').forEach(c => { c.onclick = () => applyPoster(c.dataset.url, c); });
      } catch (_) { g.innerHTML = '<div class="studio-empty">抽帧失败</div>'; }
    };

    const loadUrlInput = () => {
      const g = $('coverStudioGrid');
      g.innerHTML = `
        <div class="cover-url-box">
          <input id="customPosterUrlInput" class="note-textarea" style="min-height:42px;height:42px;resize:none;" placeholder="粘贴 https://... 高清封面图地址">
          <button class="btn-play" id="applyCustomPosterBtn" style="height:38px;font-size:12px;padding:0 18px;">应用为封面</button>
        </div>
      `;
      $('applyCustomPosterBtn').onclick = () => {
        const u = $('customPosterUrlInput').value.trim();
        if (!u) { S.toast('请先粘贴图片链接'); return; }
        applyPoster(u, $('applyCustomPosterBtn'));
      };
    };

    const setTab = activeId => ['csTabSearch', 'csTabFrames', 'csTabUrl'].forEach(id => { const el = $(id); if (el) el.classList.toggle('active', id === activeId); });
    $('csTabSearch').onclick = () => { setTab('csTabSearch'); loadSearch(); };
    $('csTabFrames').onclick = () => { setTab('csTabFrames'); loadFrames(); };
    $('csTabUrl').onclick = () => { setTab('csTabUrl'); loadUrlInput(); };
    $('csLockBtn').onclick = async () => {
      try {
        const r = await fetch(`/api/movie/${movie.id}/lock-poster`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locked: true }) });
        const d = await r.json();
        S.toast(d.code === 0 ? '已锁定当前封面，重刮时不会覆盖' : (d.msg || '锁定失败'));
      } catch (_) { S.toast('锁定封面失败'); }
    };
    loadSearch();
  }

  // =========================================================================
  // AI 剧场馆长（右侧悬浮抽屉：支持「当前作品单点」与「全库馆长全局」双模式 + 光丝因果连接）
  // =========================================================================
  function openAiStudio(movie = null, mode = null, triggerEl = null) {
    const S = api();
    const overlay = $('aiStudioOverlay');
    const body = $('aiStudioBody');
    if (!S || !overlay || !body) return;

    aiState.movie = movie || S.getCurrentMovie() || null;
    aiState.mode = mode || (movie ? 'single' : 'global');
    if (!aiState.movie) aiState.mode = 'global';

    overlay.classList.add('open');
    S.playNote(523.25, 0.07, 'sine', 0.03);
    S.playNote(659.25, 0.11, 'triangle', 0.03, 0.05);

    // A+B=C 因果连接：单点模式从主舞台海报发射一道香槟金光丝接入 AI 抽屉上下文槽
    if (aiState.mode === 'single' && S.launchProjectile) {
      const fromEl = $('stagePosterBox') || triggerEl;
      if (fromEl) {
        const a = fromEl.getBoundingClientRect();
        const tx = Math.max(window.innerWidth - 240, 120);
        const ty = 155;
        S.launchProjectile(a.left + a.width / 2, a.top + a.height / 2, tx, ty, {
          dur: 0.36,
          glyph: '✦',
          color: '#ffe6a3',
          trailColor: '#e5c690',
          burstColors: ['#fff4d6', '#e5c690', '#9ecbff'],
          fontSize: 18
        });
      }
    }

    renderAiDrawer();
  }

  function renderAiDrawer() {
    const S = api();
    const body = $('aiStudioBody');
    if (!S || !body) return;

    const m = aiState.movie;
    const isSingle = aiState.mode === 'single' && !!m;
    $('aiStudioTitle').textContent = isSingle ? 'AI 剧场助手 · 单片聚焦' : 'ORIKA AI 剧场馆长 · 全局';

    body.innerHTML = `
      <div class="ai-mode-switch">
        <button class="ai-mode-btn ${isSingle ? 'active' : ''}" id="aiModeSingleBtn" ${!m ? 'disabled' : ''}>当前作品 (单点)</button>
        <button class="ai-mode-btn ${!isSingle ? 'active' : ''}" id="aiModeGlobalBtn">全库馆长 (全局)</button>
      </div>

      ${isSingle ? `
        <div class="ai-context-dock">
          <div class="ai-ctx-poster">${S.renderPosterImg(m, 'decoding="async"')}</div>
          <div class="ai-ctx-info">
            <span class="ai-ctx-badge">已锚定当前作品</span>
            <strong>${S.esc(m.title || m.fileName)}</strong>
            <span>${S.esc(m.avid || m.type || '')}${m.releaseDate ? ` · ${S.esc(m.releaseDate)}` : ''}</span>
          </div>
        </div>
        <div class="ai-lens-row">
          <button class="ai-lens-btn" id="aiTranslateBtn">${ICONS.globe}<span>翻译润色</span></button>
          <button class="ai-lens-btn" id="aiAutoTagBtn">${ICONS.tag}<span>提炼标签</span></button>
          <button class="ai-lens-btn" id="aiGuideBtn">${ICONS.compass}<span>观影导览</span></button>
        </div>
      ` : `
        <div class="ai-global-prompts">
          <button class="ai-prompt-chip" data-ap="根据我片库的收藏风格，今晚推荐 3 部最适合看的作品">今晚挑 3 部片</button>
          <button class="ai-prompt-chip" data-ap="帮我总结一下我本地片库的口味偏好与代表导演或演员">分析我的观影口味</button>
          <button class="ai-prompt-chip" data-ap="帮我找几部适合深夜静心观看的高分佳作并说明理由">深夜高分推荐</button>
        </div>
      `}

      <div class="ai-chat-stream" id="aiChatStream">
        ${aiState.history.length ? aiState.history.map(msg => `
          <div class="ai-bubble ${msg.role}">
            <div class="ai-bubble-inner">${S.esc(msg.text).replace(/\n/g, '<br>')}</div>
          </div>
        `).join('') : `
          <div class="ai-welcome-note">
            ${isSingle
              ? '已与主舞台海报建立上下文连接。点击上方三个镜头指令，或直接向我询问本片的剧情看点、风格相似作。'
              : '我是 ORIKA 剧场馆长，随时可按情绪选片、解读全库偏好或为你规划今晚片单。'}
          </div>
        `}
      </div>

      <div class="ai-chat-composer">
        <input class="ai-chat-inp" id="aiChatInput" placeholder="${isSingle ? '问问本片看点，或让 AI 推荐同氛围作品…' : '向全库馆长提问：想看什么氛围、题材或节奏？'}">
        <button class="btn-play" id="aiChatSendBtn" style="height:38px;font-size:12px;padding:0 16px;">发送</button>
      </div>
    `;

    fetch('/api/ai/status').then(r => r.json()).then(d => {
      const el = $('aiStatusStrip');
      if (!el) return;
      const st = d.data || {};
      const ok = st.available || st.enabled || st.configured || st.ok || st.online;
      const modelName = st.currentModel || st.model || '';
      el.textContent = ok
        ? `已连接${modelName ? ` · ${modelName}` : ''}${st.provider ? ` (${st.provider})` : ''}`
        : '离线（需在原版设置配置 API Key / Ollama）';
    }).catch(() => {});

    $('aiModeSingleBtn').onclick = () => {
      if (!aiState.movie) return;
      aiState.mode = 'single';
      S.playNote(587.33, 0.05, 'sine', 0.025);
      renderAiDrawer();
    };
    $('aiModeGlobalBtn').onclick = () => {
      aiState.mode = 'global';
      S.playNote(493.88, 0.05, 'sine', 0.025);
      renderAiDrawer();
    };

    const appendBubble = (role, text) => {
      aiState.history.push({ role, text });
      const stream = $('aiChatStream');
      if (!stream) return;
      const w = stream.querySelector('.ai-welcome-note');
      if (w) w.remove();
      const div = document.createElement('div');
      div.className = `ai-bubble ${role} bubble-in`;
      div.innerHTML = `<div class="ai-bubble-inner">${S.esc(text).replace(/\n/g, '<br>')}</div>`;
      stream.appendChild(div);
      stream.scrollTop = stream.scrollHeight;
      return div;
    };

    const showThinking = label => {
      const stream = $('aiChatStream');
      if (!stream) return null;
      const w = stream.querySelector('.ai-welcome-note');
      if (w) w.remove();
      const div = document.createElement('div');
      div.className = 'ai-bubble assistant thinking';
      div.innerHTML = `<div class="ai-bubble-inner"><span class="ai-wave-dots"><i></i><i></i><i></i></span> ${S.esc(label)}</div>`;
      stream.appendChild(div);
      stream.scrollTop = stream.scrollHeight;
      return div;
    };

    const formatAiErr = (msg, fallback) => {
      const raw = String(msg || fallback || 'AI 请求失败');
      if (/401|expired|invalid.*key|unauthorized|密钥/i.test(raw)) {
        return '当前配置的 AI API Key 已失效或过期（HTTP 401）。请前往右上角「原版工作台 → 设置 → AI 配置」更新有效密钥，或切换至本地 Ollama 模型。';
      }
      return raw;
    };

    if (isSingle && $('aiTranslateBtn')) {
      $('aiTranslateBtn').onclick = async () => {
        const th = showThinking('正在润色中文标题与剧情简介…');
        try {
          const r = await fetch(`/api/ai/translate/${m.id}`, { method: 'POST' }).then(x => x.json());
          if (th) th.remove();
          const out = r.code === 0 ? (r.data && (r.data.title || r.data.translatedTitle || r.data.overview || JSON.stringify(r.data))) : formatAiErr(r.msg, '翻译失败');
          appendBubble('assistant', r.code === 0 ? `【翻译润色完成】\n${out}` : out);
          if (r.code === 0) S.toast('AI 翻译完成');
        } catch (_) { if (th) th.remove(); appendBubble('assistant', 'AI 翻译请求失败'); }
      };
    }

    if (isSingle && $('aiAutoTagBtn')) {
      $('aiAutoTagBtn').onclick = async () => {
        const th = showThinking('正在分析影片氛围并自动提炼标签…');
        try {
          const r = await fetch(`/api/ai/tags/${m.id}`, { method: 'POST' }).then(x => x.json());
          if (th) th.remove();
          const tags = r.code === 0 ? (Array.isArray(r.data) ? r.data : (r.data && r.data.tags) || []) : [];
          appendBubble('assistant', r.code === 0 ? `【已提炼并贴入标签】\n${tags.length ? tags.map(t => `#${typeof t === 'string' ? t : t.name}`).join('  ') : '标签已更新'}` : formatAiErr(r.msg, '打标失败'));
          if (r.code === 0 && S.refreshHero) S.refreshHero();
        } catch (_) { if (th) th.remove(); appendBubble('assistant', 'AI 打标请求失败'); }
      };
    }

    if (isSingle && $('aiGuideBtn')) {
      $('aiGuideBtn').onclick = async () => {
        const th = showThinking('正在撰写本片观影导览与核心看点…');
        try {
          const r = await fetch(`/api/ai/guide/${m.id}`).then(x => x.json());
          if (th) th.remove();
          const txt = r.code === 0 ? (typeof r.data === 'string' ? r.data : (r.data && (r.data.guide || r.data.content || r.data.summary)) || '暂无导览') : formatAiErr(r.msg, '生成失败');
          appendBubble('assistant', txt);
        } catch (_) { if (th) th.remove(); appendBubble('assistant', 'AI 观影导览请求失败'); }
      };
    }

    const sendChat = async textOverride => {
      const inp = $('aiChatInput');
      const q = (textOverride || (inp ? inp.value : '')).trim();
      if (!q) return;
      if (inp) inp.value = '';
      appendBubble('user', q);
      const th = showThinking(isSingle ? '正在结合本片上下文思考…' : '馆长正在翻阅你的片库档案…');
      try {
        const r = await fetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: isSingle ? `当前作品《${m.title || m.fileName}》(${m.avid || ''})：${q}` : q,
            movieId: isSingle ? m.id : undefined
          })
        }).then(x => x.json());
        if (th) th.remove();
        const reply = r.code === 0
          ? (typeof r.data === 'string' ? r.data : (r.data && (r.data.reply || r.data.content || r.data.message || r.data.text)) || 'AI 已收到')
          : formatAiErr(r.msg, 'AI 服务暂不可用（请先在原版设置中配置 API Key 或启动 Ollama）');
        appendBubble('assistant', reply);
      } catch (_) {
        if (th) th.remove();
        appendBubble('assistant', 'AI 对话连接失败，请确认本地/云端模型服务已开启。');
      }
    };

    if ($('aiChatSendBtn')) $('aiChatSendBtn').onclick = () => sendChat();
    if ($('aiChatInput')) $('aiChatInput').onkeydown = e => { if (e.key === 'Enter') sendChat(); };
    body.querySelectorAll('[data-ap]').forEach(btn => {
      btn.onclick = () => sendChat(btn.dataset.ap);
    });
  }

  function initControls() {
    const cs = $('coverStudioOverlay');
    if (cs) {
      cs.onclick = e => { if (e.target.id === 'coverStudioOverlay') cs.classList.remove('open'); };
      if ($('closeCoverStudioBtn')) $('closeCoverStudioBtn').onclick = () => cs.classList.remove('open');
    }
    const ai = $('aiStudioOverlay');
    if (ai) {
      ai.onclick = e => { if (e.target.id === 'aiStudioOverlay') ai.classList.remove('open'); };
      if ($('closeAiStudioBtn')) $('closeAiStudioBtn').onclick = () => ai.classList.remove('open');
    }
  }

  window.ORIKA_STUDIO = {
    renderRadar,
    renderConsole,
    openCoverStudio,
    openAiStudio,
    initControls
  };
})();

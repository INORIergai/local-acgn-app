/* ==========================================================================
   ORIKA Stage v19 · 在线与次元生态大厅 & 剧场弹幕引擎（stage-online.js）
   - 全部 6 大频道彻底重做：焦点头条 + 横向胶片轨 + 定制 SVG 图标 + 100% 卡片真实可点击
   - 修复所有后端数据字段映射（merged / items / guesses / text / series/list / quark/recent）
   - 内嵌播放器弹幕引擎：支持在线弹幕库匹配 + 本地剧场实时发射弹幕（持久化）
   ========================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const S = () => window.ORIKA_STAGE || null;

  const IC = {
    hub: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    tv: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>',
    book: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
    game: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="4"/><line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><circle cx="15.5" cy="11" r="1"/><circle cx="17.5" cy="13" r="1"/></svg>',
    magnet: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15v-4a6 6 0 1 1 12 0v4"/><path d="M6 15v4h4v-4M14 15v4h4v-4"/></svg>',
    cloud: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>',
    search: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    play: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
    sync: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>'
  };

  const oState = {
    tab: 'hub',        // hub | anime | reading | acg | bt_bgm | cloud
    animeSub: 'follows', // follows | sources | bilibili | hongguo
    readKind: 'novel',   // manga | novel
    novelFontSize: 17,
    readerCtx: null
  };

  function safeList(d) {
    if (!d || d.code !== 0) return [];
    if (Array.isArray(d.data)) return d.data;
    if (d.data && Array.isArray(d.data.merged)) return d.data.merged;
    if (d.data && Array.isArray(d.data.items)) return d.data.items;
    if (d.data && Array.isArray(d.data.list)) return d.data.list;
    if (d.data && Array.isArray(d.data.results)) return d.data.results;
    if (d.data && Array.isArray(d.data.guesses)) return d.data.guesses;
    if (d.data && Array.isArray(d.data.episodes)) return d.data.episodes;
    if (d.data && Array.isArray(d.data.chapters)) return d.data.chapters;
    return [];
  }

  function proxyCover(url) {
    if (!url) return '';
    if (url.startsWith('/api/')) return url;
    if (/^https?:\/\//i.test(url)) return `/api/movie/poster/proxy?url=${encodeURIComponent(url)}`;
    return url;
  }

  function coverTag(url, title) {
    const api = S();
    const t = api ? api.esc(title || '') : '';
    if (!url) return `<div class="poster-fallback">${t || 'ORIKA'}</div>`;
    return `<img src="${api ? api.esc(proxyCover(url)) : url}" alt="${t}" loading="lazy" onerror="this.outerHTML='<div class=poster-fallback>${t || 'ORIKA'}</div>'">`;
  }

  // =========================================================================
  // 主渲染入口
  // =========================================================================
  async function renderOnline() {
    const body = $('onlineBody');
    const api = S();
    if (!body || !api) return;

    const tabs = [
      ['hub', IC.hub, '跨媒体大厅'],
      ['anime', IC.tv, '在线动画 & 短剧'],
      ['reading', IC.book, '漫画 & 轻小说'],
      ['acg', IC.game, 'Galgame & 百科'],
      ['bt_bgm', IC.magnet, 'BT & Bangumi'],
      ['cloud', IC.cloud, '云盘 & 远程库']
    ];

    body.innerHTML = `
      <div class="studio-header">
        <div>
          <div class="eyebrow-pill">ONLINE & ACGN ECOSYSTEM · 在线剧场大厅</div>
          <h2 class="studio-title">在线追番、阅读与次元生态中枢</h2>
        </div>
        <div class="studio-tab-bar">
          ${tabs.map(([id, ic, lbl]) => `
            <button class="studio-tab ${oState.tab === id ? 'active' : ''}" data-otab="${id}">${ic}<span>${lbl}</span></button>
          `).join('')}
        </div>
      </div>
      <div id="onlineContent" class="online-stage-in"><div class="studio-loading">正在接入在线生态信号…</div></div>
    `;

    body.querySelectorAll('[data-otab]').forEach(btn => {
      btn.onclick = () => {
        oState.tab = btn.dataset.otab;
        api.playNote(523.25, 0.05, 'sine', 0.025);
        renderOnline();
      };
    });

    if (oState.tab === 'hub') await renderHubTab();
    else if (oState.tab === 'anime') await renderAnimeTab();
    else if (oState.tab === 'reading') await renderReadingTab();
    else if (oState.tab === 'acg') await renderAcgTab();
    else if (oState.tab === 'bt_bgm') await renderBtBgmTab();
    else await renderCloudTab();
  }

  function openChannel(tab, sub = '') {
    if (tab) oState.tab = tab;
    if (tab === 'reading' && (sub === 'manga' || sub === 'novel')) oState.readKind = sub;
    if (tab === 'anime' && sub) oState.animeSub = sub;
    renderOnline();
  }

  // =========================================================================
  // 频道 1：跨媒体大厅（焦点续看主舞台 + 热搜胶囊 + 聚合搜索）
  // =========================================================================
  async function renderHubTab() {
    const box = $('onlineContent');
    const api = S();
    const [contRes, hotRes] = await Promise.all([
      fetch('/api/online/continue?rank=1').then(r => r.json()).catch(() => null),
      fetch('/api/online/hot?limit=12').then(r => r.json()).catch(() => null)
    ]);

    const contList = safeList(contRes);
    const rawHot = safeList(hotRes);
    const hotWords = rawHot
      .map(w => (typeof w === 'string' ? w : (w.text || w.query || w.title || w.word || '')))
      .filter(txt => txt && !/^https?:\/\//i.test(txt) && txt.length <= 28)
      .slice(0, 10);

    const heroItem = contList[0] || null;
    const restCont = contList.slice(1, 14);

    box.innerHTML = `
      <div class="online-command-bar">
        <div class="online-search-row">
          <span class="online-search-ic">${IC.search}</span>
          <input class="online-search-inp" id="onlineHubSearchInp" placeholder="一站式跨媒体搜索：输入番名、漫画名、轻小说或剧集…">
          <select class="wall-select" id="onlineHubMediaSel" style="height:40px;">
            <option value="">全部媒体</option>
            <option value="anime">在线动画</option>
            <option value="drama">剧集 / 短剧</option>
            <option value="manga">在线漫画</option>
            <option value="novel">轻小说</option>
          </select>
          <button class="btn-play" id="onlineHubSearchBtn" style="height:40px;padding:0 20px;font-size:13px;gap:6px;">${IC.hub}<span>聚合搜索</span></button>
        </div>
        ${hotWords.length ? `
          <div class="online-hot-row">
            <span class="online-hot-lbl">近期热搜</span>
            ${hotWords.map(txt => `<button class="online-hot-chip" data-hq="${api.esc(txt)}">${api.esc(txt)}</button>`).join('')}
          </div>
        ` : ''}
      </div>

      <div id="onlineHubResults"></div>

      ${heroItem ? `
        <div class="online-section-head"><strong>焦点续看 · 正在追更</strong><span>跨媒体同步进度 · 共 ${contList.length} 条</span></div>
        <div class="online-focal-card">
          <div class="online-focal-art">${coverTag(heroItem.cover || heroItem.posterPath, heroItem.title || heroItem.seriesTitle)}</div>
          <div class="online-focal-info">
            <div class="eyebrow-pill">CONTINUE · ${api.esc(String(heroItem.kind || heroItem.media || 'online').toUpperCase())}</div>
            <h3>${api.esc(heroItem.title || heroItem.seriesTitle || '未命名')}</h3>
            <div class="online-focal-meta">
              ${heroItem.sourceName ? `<span>片源：${api.esc(heroItem.sourceName)}</span>` : ''}
              ${heroItem.adapter ? `<span>书源：${api.esc(heroItem.adapter)}</span>` : ''}
              ${heroItem.chapterName ? `<span>章节：${api.esc(heroItem.chapterName)}</span>` : ''}
              ${heroItem.episodeNo ? `<span>第 ${heroItem.episodeNo} 集</span>` : ''}
              ${heroItem.percent ? `<span>已完成 ${heroItem.percent}%</span>` : ''}
            </div>
            ${heroItem.percent ? `<div class="progress-track" style="max-width:360px;"><div class="progress-bar" style="width:${heroItem.percent}%"></div></div>` : ''}
            <div class="online-focal-acts">
              <button class="btn-play" id="hubResumeHeroBtn" style="height:38px;font-size:13px;padding:0 22px;gap:6px;">${IC.play}<span>${heroItem.media === 'reading' ? '立即续读' : '立即续看'}</span></button>
              <button class="wall-tool-btn" id="hubExploreChannelBtn">${heroItem.media === 'reading' ? '进入书架大厅 →' : '进入动画大厅 →'}</button>
            </div>
          </div>
        </div>
      ` : '<div class="studio-empty">暂无跨媒体在线续看记录，试试上方聚合搜索或切换频道探索吧。</div>'}

      ${restCont.length ? `
        <div class="online-section-head" style="margin-top:20px;"><strong>其余在追轨道</strong><span>点击任意卡片直接续看 / 续读</span></div>
        <div class="online-mini-rail">
          ${restCont.map((it, idx) => `
            <button class="online-mini-card" data-cidx="${idx + 1}" style="animation-delay:${idx * 40}ms">
              <div class="online-mini-thumb">${coverTag(it.cover || it.posterPath, it.title || it.seriesTitle)}</div>
              <div class="online-mini-meta">
                <span class="mini-kind-tag">${api.esc(it.kind || it.media || 'online')}</span>
                <strong>${api.esc(it.title || it.seriesTitle || '未命名')}</strong>
                <span>${api.esc(it.chapterName || (it.episodeNo ? `第 ${it.episodeNo} 集` : (it.percent ? `已看 ${it.percent}%` : it.sourceName || '')))}</span>
              </div>
            </button>
          `).join('')}
        </div>
      ` : ''}
    `;

    const openContinueItem = it => {
      if (!it) return;
      api.playNote(587.33, 0.06, 'triangle', 0.03);
      if (it.media === 'reading' && it.adapter && it.bookUrl) {
        openReadingChapters(it.adapter, it.bookUrl, it.title, it.kind || 'novel', it.chapterIndex || 0);
      } else if (it.media === 'book' && it.id) {
        window.open(it.type === 'comic' ? `comic-reader.html?id=${it.id}` : `novel-reader.html?id=${it.id}`, '_blank');
      } else if (it.sourceId && (it.sourceUrl || it.url)) {
        resolveAndPlayOnline(it.sourceId, it.sourceUrl || it.url, it.title || '在线播放');
      } else if (it.title || it.seriesTitle) {
        searchAnimeAndOpen(it.title || it.seriesTitle);
      }
    };

    if ($('hubResumeHeroBtn')) $('hubResumeHeroBtn').onclick = () => openContinueItem(heroItem);
    if ($('hubExploreChannelBtn')) $('hubExploreChannelBtn').onclick = () => {
      openChannel(heroItem && heroItem.media === 'reading' ? 'reading' : 'anime');
    };
    box.querySelectorAll('[data-cidx]').forEach(el => {
      el.onclick = () => openContinueItem(contList[Number(el.dataset.cidx)]);
    });

    const doHubSearch = async q => {
      if (!q.trim()) return;
      const media = $('onlineHubMediaSel') ? $('onlineHubMediaSel').value : '';
      const resBox = $('onlineHubResults');
      resBox.innerHTML = '<div class="studio-loading">正在跨源并发检索…</div>';
      try {
        const [onlineRes, readRes] = await Promise.all([
          fetch(`/api/online/search?q=${encodeURIComponent(q.trim())}${media ? `&media=${encodeURIComponent(media)}` : ''}`).then(r => r.json()).catch(() => null),
          (!media || media === 'manga' || media === 'novel')
            ? fetch(`/api/media-source/reading/search?q=${encodeURIComponent(q.trim())}&kind=${media === 'manga' ? 'manga' : 'novel'}`).then(r => r.json()).catch(() => null)
            : Promise.resolve(null)
        ]);
        const items = [...safeList(onlineRes), ...safeList(readRes)].slice(0, 28);
        if (!items.length) {
          resBox.innerHTML = `<div class="studio-empty">跨媒体聚合未找到「${api.esc(q)}」，可切到「在线动画」或「漫画 & 轻小说」指定源检索。</div>`;
          return;
        }
        resBox.innerHTML = `
          <div class="online-section-head"><strong>跨源聚合命中</strong><span>共 ${items.length} 条 · 点击卡片直接选集或阅读</span></div>
          <div class="online-card-grid">
            ${items.map((it, i) => `
              <div class="online-media-card card-deal-in" data-hri="${i}" style="animation-delay:${Math.min(i * 26, 300)}ms">
                <div class="online-media-cover">${coverTag(it.cover || it.poster || it.pic || it.img, it.title || it.name)}</div>
                <div class="online-media-body">
                  <span class="release-tag">${api.esc(it.sourceName || it.adapter || it.media || '在线')}</span>
                  <strong>${api.esc(it.title || it.name || '未命名')}</strong>
                  <span class="online-media-sub">${api.esc(it.latest || it.author || it.remarks || it.desc || '点击打开')}</span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
        resBox.querySelectorAll('[data-hri]').forEach(el => {
          el.onclick = () => {
            const it = items[Number(el.dataset.hri)];
            if ((it.kind === 'manga' || it.kind === 'novel' || it.adapter) && (it.adapter || it.sourceId) && (it.url || it.bookUrl)) {
              openReadingChapters(it.adapter || it.sourceId, it.url || it.bookUrl, it.title || it.name, it.kind || 'novel');
            } else if (it.sourceId && (it.url || it.detailUrl)) {
              openAnimeEpisodes(it.sourceId, it.url || it.detailUrl, it.title || it.name);
            } else {
              searchAnimeAndOpen(it.title || it.name);
            }
          };
        });
      } catch (_) {
        resBox.innerHTML = '<div class="studio-empty">聚合搜索请求失败</div>';
      }
    };

    $('onlineHubSearchBtn').onclick = () => doHubSearch($('onlineHubSearchInp').value);
    $('onlineHubSearchInp').onkeydown = e => { if (e.key === 'Enter') doHubSearch($('onlineHubSearchInp').value); };
    box.querySelectorAll('[data-hq]').forEach(b => {
      b.onclick = () => {
        $('onlineHubSearchInp').value = b.dataset.hq;
        doHubSearch(b.dataset.hq);
      };
    });
  }

  // 快速通过番名找在线源并弹窗选集（供追番表 / B站转接使用）
  async function searchAnimeAndOpen(title) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api) return;
    $('onlineReaderTitle').textContent = `跨源选集 · ${title}`;
    body.innerHTML = `<div class="studio-loading">正在全网番剧源中匹配《${api.esc(title)}》…</div>`;
    overlay.classList.add('open');
    try {
      const d = await fetch(`/api/media-source/search?q=${encodeURIComponent(title)}`).then(r => r.json());
      const list = safeList(d);
      if (!list.length) {
        body.innerHTML = `<div class="studio-empty">暂未在已启用片源中搜到《${api.esc(title)}》，可尝试更换关键词搜索。</div>`;
        return;
      }
      body.innerHTML = `
        <div class="online-section-head"><strong>已匹配 ${list.length} 个片源版本</strong><span>点击任一版本展开选集播放</span></div>
        <div class="online-card-grid">
          ${list.slice(0, 18).map((it, i) => `
            <div class="online-media-card" data-qsi="${i}">
              <div class="online-media-cover">${coverTag(it.cover || it.pic, it.title || it.name)}</div>
              <div class="online-media-body">
                <span class="release-tag">${api.esc(it.sourceName || it.sourceId || '片源')}</span>
                <strong>${api.esc(it.title || it.name)}</strong>
                <span class="online-media-sub">${api.esc(it.remarks || it.year || '点击选集')}</span>
              </div>
            </div>
          `).join('')}
        </div>
      `;
      body.querySelectorAll('[data-qsi]').forEach(el => {
        el.onclick = () => {
          const it = list[Number(el.dataset.qsi)];
          openAnimeEpisodes(it.sourceId, it.url || it.detailUrl || it.id, it.title || it.name);
        };
      });
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">片源匹配请求失败</div>';
    }
  }

  // =========================================================================
  // 频道 2：在线动画 & 短剧（追番焦点舞台 / 番剧解析源 / B站番剧 / 红果短剧）
  // =========================================================================
  async function renderAnimeTab() {
    const box = $('onlineContent');
    const api = S();

    box.innerHTML = `
      <div class="radar-subfilters">
        <button class="wall-tool-btn ${oState.animeSub === 'follows' ? 'active' : ''}" data-asub="follows">我的追番表</button>
        <button class="wall-tool-btn ${oState.animeSub === 'sources' ? 'active' : ''}" data-asub="sources">番剧解析源</button>
        <button class="wall-tool-btn ${oState.animeSub === 'bilibili' ? 'active' : ''}" data-asub="bilibili">B站番剧</button>
        <button class="wall-tool-btn ${oState.animeSub === 'hongguo' ? 'active' : ''}" data-asub="hongguo">红果短剧</button>
      </div>
      <div id="animeSubBody"><div class="studio-loading">正在加载频道内容…</div></div>
    `;

    box.querySelectorAll('[data-asub]').forEach(b => {
      b.onclick = () => {
        oState.animeSub = b.dataset.asub;
        api.playNote(523.25, 0.05, 'sine', 0.025);
        renderAnimeTab();
      };
    });

    const sub = $('animeSubBody');

    if (oState.animeSub === 'follows') {
      const [flRes, lsRes] = await Promise.all([
        fetch('/api/series/follows').then(r => r.json()).catch(() => null),
        fetch('/api/series/list').then(r => r.json()).catch(() => null)
      ]);
      const follows = safeList(flRes);
      const catalog = safeList(lsRes);
      const list = [...follows, ...catalog.filter(c => !follows.some(f => f.id === c.id))];
      if (!list.length) {
        sub.innerHTML = '<div class="studio-empty">追番清单暂无作品，切换「番剧解析源」搜片即可开播。</div>';
        return;
      }
      const hero = list[0];
      sub.innerHTML = `
        <div class="online-focal-card" style="margin-bottom:20px;">
          <div class="online-focal-art">${coverTag(hero.posterPath || hero.cover || hero.poster, hero.title)}</div>
          <div class="online-focal-info">
            <div class="eyebrow-pill">${follows.length ? 'FOLLOWING · 正在追更' : 'SERIES CATALOG · 剧集片库'}</div>
            <h3>${api.esc(hero.title || '未命名')}</h3>
            <p class="online-focal-desc">${api.esc(hero.overview || hero.originalTitle || '点击立即跨源解析剧集并在内嵌影院播放器播放。')}</p>
            <div class="online-focal-acts">
              <button class="btn-play" id="animeFollowHeroBtn" style="height:36px;font-size:12px;padding:0 18px;gap:6px;">${IC.play}<span>选集播放</span></button>
              <button class="wall-tool-btn" id="animeCheckUpdatesBtn">⚡ 实时巡检更新</button>
            </div>
          </div>
        </div>
        <div class="online-section-head"><strong>剧集与追番片单</strong><span>共 ${list.length} 部 · 点击任一作品跨源嗅探选集</span></div>
        <div class="online-card-grid">
          ${list.slice(0, 36).map((it, i) => `
            <div class="online-media-card card-deal-in" data-fli="${i}" style="animation-delay:${Math.min(i * 22, 280)}ms">
              <div class="online-media-cover">${coverTag(it.posterPath || it.cover || it.poster, it.title)}</div>
              <div class="online-media-body">
                <span class="release-tag">${api.esc(it.provider || it.type || '追番')}</span>
                <strong>${api.esc(it.title || '未命名')}</strong>
                <span class="online-media-sub">${api.esc(it.originalTitle || it.latestEpisode || '点击嗅探选集')}</span>
              </div>
            </div>
          `).join('')}
        </div>
      `;
      if ($('animeFollowHeroBtn')) $('animeFollowHeroBtn').onclick = () => searchAnimeAndOpen(hero.title);
      if ($('animeCheckUpdatesBtn')) {
        $('animeCheckUpdatesBtn').onclick = async () => {
          const b = $('animeCheckUpdatesBtn');
          b.disabled = true; b.textContent = '正在巡检追番更新…';
          api.playNote(587.33, 0.08, 'triangle', 0.035);
          try {
            const r = await fetch('/api/series/check-updates', { method: 'POST' }).then(x => x.json());
            api.toast(r.msg || '追番更新巡检已完成');
            renderAnimeChannel();
          } catch (_) { api.toast('追番巡检失败'); }
          finally { b.disabled = false; b.textContent = '⚡ 实时巡检更新'; }
        };
      }
      sub.querySelectorAll('[data-fli]').forEach(el => {
        el.onclick = () => {
          const it = list[Number(el.dataset.fli)];
          if (it) searchAnimeAndOpen(it.title);
        };
      });
    } else if (oState.animeSub === 'sources') {
      const [srcRes, freshRes, kazRes] = await Promise.all([
        fetch('/api/media-source/sources').then(r => r.json()).catch(() => null),
        fetch('/api/media-source/freshness').then(r => r.json()).catch(() => null),
        fetch('/api/media-source/kazumi-freshness').then(r => r.json()).catch(() => null)
      ]);
      const sources = safeList(srcRes).filter(s => s.kind !== 'reading');
      const kaz = (kazRes && kazRes.code === 0 && kazRes.data) || {};
      const fresh = (freshRes && freshRes.code === 0 && freshRes.data) || {};
      const kazAge = kaz.ageDays != null ? `Kazumi ${kaz.count || 0} 源 · ${kaz.ageDays} 天前更新` : `已挂载 ${sources.length} 个解析源`;

      sub.innerHTML = `
        <div class="online-source-hub">
          <div class="source-hub-meta">
            <span class="eyebrow-pill">LIVE SOURCE ENGINE · 动漫源实时嗅探中枢</span>
            <span class="source-hub-age" id="srcFreshNote">${api.esc(kazAge)}${fresh.stale ? '（建议刷新）' : ''}</span>
          </div>
          <div class="source-hub-actions">
            <button class="wall-tool-btn" id="srcRefreshSubBtn">⚡ 刷新订阅源</button>
            <button class="wall-tool-btn" id="srcRefreshKazumiBtn">🔄 更新 Kazumi 规则</button>
            <button class="wall-tool-btn" id="srcProbeHealthBtn">📡 全源健康探活</button>
            <button class="wall-tool-btn" id="srcClearCoolBtn">♻ 重置冷却</button>
          </div>
        </div>
        <div id="srcHealthMatrix" class="source-health-matrix" style="display:none;"></div>

        <div class="online-command-bar" style="margin-bottom:16px;">
          <div class="online-search-row">
            <span class="online-search-ic">${IC.search}</span>
            <input class="online-search-inp" id="animeSrcQuery" placeholder="搜索在线动画 / 番剧 / 电影名称，或点下方直接实时刮取最新番剧…">
            <select class="wall-select" id="animeSrcSelect" style="height:40px;max-width:200px;">
              <option value="">自动聚合全部源 (${sources.length})</option>
              ${sources.map(s => `<option value="${api.esc(s.id || s.sourceId)}">${api.esc(s.name || s.id)}</option>`).join('')}
            </select>
            <button class="btn-play" id="animeSrcSearchBtn" style="height:40px;padding:0 20px;font-size:13px;">搜片源</button>
          </div>
          <div class="online-hot-row">
            <span class="online-hot-lbl">快捷试搜</span>
            ${['葬送的芙莉莲', '鬼灭之刃', '孤独摇滚', '进击的巨人', '冰之城墙', '迷宫饭'].map(kw => `<button class="online-hot-chip" data-aq="${kw}">${kw}</button>`).join('')}
            <button class="online-hot-chip" id="animeBrowseLatestBtn" style="margin-left:auto;border-color:rgba(229,198,144,0.45);color:var(--accent);">✦ 实时刮取最新番剧</button>
          </div>
        </div>
        <div id="animeSrcResults"><div class="studio-loading">正在实时刮取各动漫源最新热播番剧…</div></div>
      `;

      const renderAnimeCards = (list, headingTitle, headingSub, fallbackSid = '') => {
        const out = $('animeSrcResults');
        if (!out) return;
        if (!list.length) { out.innerHTML = `<div class="studio-empty">${api.esc(headingSub || '未获取到结果，请尝试切换其他源或点击「更新 Kazumi 规则」')}</div>`; return; }
        out.innerHTML = `
          <div class="online-section-head"><strong>${api.esc(headingTitle)}</strong><span>${api.esc(headingSub)}</span></div>
          <div class="online-card-grid">
            ${list.slice(0, 36).map((it, i) => `
              <div class="online-media-card card-deal-in" data-asi="${i}" style="animation-delay:${Math.min(i * 20, 260)}ms">
                <div class="online-media-cover">${coverTag(it.cover || it.pic || it.img, it.title || it.name)}</div>
                <div class="online-media-body">
                  <span class="release-tag">${api.esc(it.sourceName || it.sourceId || '番剧源')}</span>
                  <strong>${api.esc(it.title || it.name)}</strong>
                  <span class="online-media-sub">${api.esc(it.remarks || it.latest || it.year || '点击嗅探选集')}</span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
        out.querySelectorAll('[data-asi]').forEach(el => {
          el.onclick = () => {
            const it = list[Number(el.dataset.asi)];
            openAnimeEpisodes(it.sourceId || fallbackSid, it.url || it.detailUrl || it.id, it.title || it.name);
          };
        });
      };

      const loadLatestBrowse = async () => {
        const out = $('animeSrcResults');
        if (out) out.innerHTML = '<div class="studio-loading">正在并发刮取多动漫源最新上架番剧…</div>';
        try {
          const d = await fetch('/api/media-source/browse?kind=anime&limit=30').then(r => r.json());
          const list = safeList(d);
          renderAnimeCards(list, '多源实时刮取 · 最新番剧', `已聚合 ${list.length} 部实时在播番剧 · 点击选集嗅探`);
        } catch (_) { if (out) out.innerHTML = '<div class="studio-empty">实时刮取超时，请直接输入番名搜索或点击上方「全源健康探活」。</div>'; }
      };

      const loadSingleSourceCatalog = async (sid, sname) => {
        const out = $('animeSrcResults');
        if (out) out.innerHTML = `<div class="studio-loading">正在实时刮取「${api.esc(sname)}」最新目录…</div>`;
        try {
          const d = await fetch(`/api/media-source/catalog?source=${encodeURIComponent(sid)}&limit=36`).then(r => r.json());
          const list = safeList(d);
          renderAnimeCards(list, `${sname} · 源站实时目录`, `刮取到 ${list.length} 部作品`, sid);
        } catch (_) { if (out) out.innerHTML = '<div class="studio-empty">该源目录暂不可达，可点击「人机验证」或切换其他绿灯源。</div>'; }
      };

      const runAnimeSearch = async kw => {
        const q = (kw || $('animeSrcQuery').value).trim();
        if (!q) return;
        $('animeSrcQuery').value = q;
        const sid = $('animeSrcSelect').value;
        const out = $('animeSrcResults');
        out.innerHTML = '<div class="studio-loading">正在跨源嗅探在线番剧…</div>';
        try {
          const url = `/api/media-source/search?q=${encodeURIComponent(q)}${sid ? `&sourceId=${encodeURIComponent(sid)}` : ''}`;
          const d = await fetch(url).then(r => r.json());
          const list = safeList(d);
          renderAnimeCards(list, `片源命中 · ${q}`, `共 ${list.length} 条 · 点击嗅探选集`, sid);
        } catch (_) { out.innerHTML = '<div class="studio-empty">在线番剧检索失败</div>'; }
      };

      $('srcRefreshSubBtn').onclick = async () => {
        const b = $('srcRefreshSubBtn'); b.disabled = true; b.textContent = '刷新中…';
        try {
          const r = await fetch('/api/media-source/refresh', { method: 'POST' }).then(x => x.json());
          api.toast(r.msg || '订阅片源已刷新');
          api.playNote(659.25, 0.1, 'triangle', 0.04);
        } catch (_) { api.toast('刷新失败'); }
        finally { b.disabled = false; b.textContent = '⚡ 刷新订阅源'; }
      };
      $('srcRefreshKazumiBtn').onclick = async () => {
        const b = $('srcRefreshKazumiBtn'); b.disabled = true; b.textContent = '拉取规则中…';
        try {
          const r = await fetch('/api/media-source/refresh-kazumi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }).then(x => x.json());
          api.toast(r.msg || 'Kazumi 规则已更新');
          api.playNote(783.99, 0.12, 'triangle', 0.04);
        } catch (_) { api.toast('拉取 Kazumi 规则失败'); }
        finally { b.disabled = false; b.textContent = '🔄 更新 Kazumi 规则'; }
      };
      $('srcClearCoolBtn').onclick = async () => {
        try {
          await fetch('/api/media-source/health/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true }) });
          api.toast('已重置全部片源冷却记录');
        } catch (_) { api.toast('重置失败'); }
      };
      $('srcProbeHealthBtn').onclick = async () => {
        const b = $('srcProbeHealthBtn'); const boxM = $('srcHealthMatrix');
        b.disabled = true; b.textContent = '探活嗅探中…';
        boxM.style.display = 'flex';
        boxM.innerHTML = '<div class="studio-loading" style="width:100%;padding:12px;">正在并发检测各动漫源连通性与延迟…</div>';
        try {
          const r = await fetch('/api/media-source/status?force=1').then(x => x.json());
          const arr = safeList(r);
          boxM.innerHTML = arr.slice(0, 48).map(s => {
            const ok = s.ok || s.alive || s.status === 'ok';
            const needVerify = s.needVerify || s.cf || s.status === 'verify';
            return `
              <div class="src-health-chip ${ok ? 'ok' : (needVerify ? 'warn' : 'bad')}" data-sid="${api.esc(s.id)}" data-sname="${api.esc(s.name || s.id)}">
                <i class="src-dot"></i>
                <span>${api.esc(s.name || s.id)}</span>
                ${s.ms ? `<small>${s.ms}ms</small>` : ''}
                ${!ok ? `<button class="src-verify-mini" data-verify-sid="${api.esc(s.id)}" title="打开浏览器过人机验证救回">验证</button>` : ''}
              </div>
            `;
          }).join('');
          boxM.querySelectorAll('.src-health-chip').forEach(ch => {
            ch.onclick = e => {
              const vbtn = e.target.closest('[data-verify-sid]');
              if (vbtn) {
                e.stopPropagation();
                const vid = vbtn.dataset.verifySid;
                api.toast(`正在打开人机验证窗口：${ch.dataset.sname}…`);
                fetch('/api/media-source/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceId: vid }) })
                  .then(x => x.json()).then(vr => api.toast(vr.msg || '验证结束')).catch(() => api.toast('验证异常'));
                return;
              }
              loadSingleSourceCatalog(ch.dataset.sid, ch.dataset.sname);
            };
          });
        } catch (_) { boxM.innerHTML = '<div class="studio-empty">健康探活失败</div>'; }
        finally { b.disabled = false; b.textContent = '📡 全源健康探活'; }
      };

      $('animeSrcSearchBtn').onclick = () => runAnimeSearch();
      $('animeSrcQuery').onkeydown = e => { if (e.key === 'Enter') runAnimeSearch(); };
      if ($('animeBrowseLatestBtn')) $('animeBrowseLatestBtn').onclick = loadLatestBrowse;
      sub.querySelectorAll('[data-aq]').forEach(b => { b.onclick = () => runAnimeSearch(b.dataset.aq); });
      loadLatestBrowse();
    } else if (oState.animeSub === 'bilibili') {
      const [stRes, catRes] = await Promise.all([
        fetch('/api/bilibili/status').then(r => r.json()).catch(() => null),
        fetch('/api/bilibili/catalog').then(r => r.json()).catch(() => null)
      ]);
      const st = (stRes && stRes.data) || {};
      const list = safeList(catRes);
      const hero = list[0] || null;
      sub.innerHTML = `
        <div class="vault-status-pill" style="margin-bottom:16px;">
          <span class="scan-pulse-dot" style="background:${st.isLogin ? 'var(--ok)' : 'var(--accent)'}"></span>
          <span>B站账号状态：<b>${st.isLogin ? `已登录 (${api.esc(st.uname || '会员')})` : '访客模式（可浏览公开目录并一键跨源解析播放）'}</b></span>
        </div>
        ${hero ? `
          <div class="online-focal-card" style="margin-bottom:20px;">
            <div class="online-focal-art">${coverTag(hero.cover || hero.pic, hero.title)}</div>
            <div class="online-focal-info">
              <div class="eyebrow-pill">BILIBILI FEATURED · 热门精选</div>
              <h3>${api.esc(hero.title)}</h3>
              <p class="online-focal-desc">${api.esc(hero.subTitle || hero.indexShow || hero.badge || '')}</p>
              <div class="online-focal-acts">
                <button class="btn-play" id="biliHeroSearchBtn" style="height:36px;font-size:12px;padding:0 18px;gap:6px;">${IC.play}<span>跨源选集播放</span></button>
                ${hero.seasonId ? `<a class="wall-tool-btn" href="https://www.bilibili.com/bangumi/play/ss${hero.seasonId}" target="_blank" style="text-decoration:none;">在 B站打开 →</a>` : ''}
              </div>
            </div>
          </div>
        ` : ''}
        ${list.length ? `
          <div class="online-card-grid">
            ${list.slice(0, 30).map((it, i) => `
              <div class="online-media-card card-deal-in" data-bi="${i}" style="animation-delay:${Math.min(i * 22, 280)}ms">
                <div class="online-media-cover">${coverTag(it.cover || it.pic, it.title)}</div>
                <div class="online-media-body">
                  <span class="release-tag">${api.esc(it.badge || 'Bilibili')}</span>
                  <strong>${api.esc(it.title)}</strong>
                  <span class="online-media-sub">${api.esc(it.subTitle || it.index_show || '点击选集或跳转')}</span>
                </div>
              </div>
            `).join('')}
          </div>
        ` : '<div class="studio-empty">B站番剧目录暂未返回数据</div>'}
      `;
      if ($('biliHeroSearchBtn') && hero) $('biliHeroSearchBtn').onclick = () => searchAnimeAndOpen(hero.title);
      sub.querySelectorAll('[data-bi]').forEach(el => {
        el.onclick = () => {
          const it = list[Number(el.dataset.bi)];
          if (!it) return;
          openBiliActionDrawer(it);
        };
      });
    } else {
      const [hotRes, discRes] = await Promise.all([
        fetch('/api/hongguo/hot').then(r => r.json()).catch(() => null),
        fetch('/api/hongguo/discover').then(r => r.json()).catch(() => null)
      ]);
      const list = safeList(discRes).length ? safeList(discRes) : safeList(hotRes);
      const renderHgCards = arr => {
        if (!arr.length) return '<div class="studio-empty">红果短剧推荐暂为空，试试上方关键词搜索。</div>';
        return `
          <div class="online-card-grid">
            ${arr.slice(0, 24).map((it, i) => `
              <div class="online-media-card card-deal-in" data-hgi="${i}" style="animation-delay:${Math.min(i * 22, 260)}ms">
                <div class="online-media-cover">${coverTag(it.cover || it.cover_url || it.thumb, it.title || it.series_name)}</div>
                <div class="online-media-body">
                  <span class="release-tag">红果短剧</span>
                  <strong>${api.esc(it.title || it.series_name || '短剧')}</strong>
                  <span class="online-media-sub">${api.esc(it.category || it.abstract || '点击查看分集')}</span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
      };
      sub.innerHTML = `
        <div class="online-command-bar" style="margin-bottom:16px;">
          <div class="online-search-row">
            <span class="online-search-ic">${IC.search}</span>
            <input class="online-search-inp" id="hgSearchInp" placeholder="搜索红果短剧名称…">
            <button class="btn-play" id="hgSearchBtn" style="height:40px;padding:0 20px;font-size:13px;">搜短剧</button>
          </div>
        </div>
        <div id="hgGridBox">${renderHgCards(list)}</div>
      `;
      const bindHgClicks = arr => {
        $('hgGridBox').querySelectorAll('[data-hgi]').forEach(el => {
          el.onclick = () => {
            const it = arr[Number(el.dataset.hgi)];
            if (it) openHongguoEpisodes(it.id || it.series_id, it.title || it.series_name);
          };
        });
      };
      bindHgClicks(list);
      const doHg = async () => {
        const q = $('hgSearchInp').value.trim();
        if (!q) return;
        $('hgGridBox').innerHTML = '<div class="studio-loading">正在搜索红果短剧…</div>';
        const d = await fetch(`/api/hongguo/search?q=${encodeURIComponent(q)}`).then(r => r.json()).catch(() => null);
        const arr = safeList(d);
        $('hgGridBox').innerHTML = arr.length ? renderHgCards(arr) : `<div class="studio-empty">未找到「${api.esc(q)}」相关短剧</div>`;
        bindHgClicks(arr);
      };
      $('hgSearchBtn').onclick = doHg;
      $('hgSearchInp').onkeydown = e => { if (e.key === 'Enter') doHg(); };
    }
  }

  function openBiliActionDrawer(it) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api) return;
    $('onlineReaderTitle').textContent = `B站番剧 · ${it.title}`;
    body.innerHTML = `
      <div class="online-focal-card">
        <div class="online-focal-art">${coverTag(it.cover || it.pic, it.title)}</div>
        <div class="online-focal-info">
          <div class="eyebrow-pill">BILIBILI · ${api.esc(it.badge || '番剧')}</div>
          <h3>${api.esc(it.title)}</h3>
          <p class="online-focal-desc">${api.esc(it.subTitle || it.index_show || '可直接跨源解析在 ORIKA 播放器中观看，或跳转 B站官方播放页。')}</p>
          <div class="online-focal-acts">
            <button class="btn-play" id="biliDrawerParseBtn" style="height:36px;font-size:12px;padding:0 18px;">跨源选集播放</button>
            ${it.seasonId ? `<a class="wall-tool-btn" href="https://www.bilibili.com/bangumi/play/ss${it.seasonId}" target="_blank" style="text-decoration:none;">在 B站官网页打开 →</a>` : ''}
          </div>
        </div>
      </div>
    `;
    overlay.classList.add('open');
    if ($('biliDrawerParseBtn')) $('biliDrawerParseBtn').onclick = () => searchAnimeAndOpen(it.title);
  }

  async function openHongguoEpisodes(seriesId, title) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api) return;
    $('onlineReaderTitle').textContent = `红果短剧 · ${title}`;
    body.innerHTML = '<div class="studio-loading">正在拉取短剧分集目录…</div>';
    overlay.classList.add('open');
    try {
      const d = await fetch(`/api/hongguo/series/${encodeURIComponent(seriesId)}/episodes`).then(r => r.json());
      const eps = safeList(d);
      if (!eps.length) {
        body.innerHTML = `<div class="studio-empty">${api.esc(d.msg || '该短剧暂未返回分集，可尝试通过全网片源搜索观看。')}</div>`;
        return;
      }
      body.innerHTML = `
        <div class="ep-pill-grid">
          ${eps.map((ep, i) => `<button class="ep-pill-btn" data-hge="${i}">${api.esc(ep.title || ep.name || `第 ${ep.index || i + 1} 集`)}</button>`).join('')}
        </div>
      `;
      body.querySelectorAll('[data-hge]').forEach(b => {
        b.onclick = async () => {
          const ep = eps[Number(b.dataset.hge)];
          const eid = ep.id || ep.item_id || ep.episodeId;
          if (!eid) { api.toast('缺少分集 ID'); return; }
          const origText = b.textContent;
          b.disabled = true;
          b.textContent = '解密准备中…';
          api.toast('正在拉取并解密红果短剧分集…');
          try {
            const pr = await fetch(`/api/hongguo/episode/${encodeURIComponent(eid)}/prepare`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ quality: '720p', mode: 'copy' })
            }).then(r => r.json());
            if (pr.code !== 0 || !pr.data || !pr.data.name) {
              api.toast(pr.msg || '红果分集解密失败');
              return;
            }
            const fname = pr.data.name;
            let ready = false;
            for (let t = 0; t < 30; t++) {
              const st = await fetch(`/api/hongguo/prepare-status?name=${encodeURIComponent(fname)}`).then(r => r.json()).catch(() => null);
              const info = (st && st.code === 0 && st.data) || {};
              if (info.state === 'ready' || info.state === 'done' || info.ready) { ready = true; break; }
              if (info.state === 'error' || info.state === 'failed') { api.toast(info.error || '分集解密失败'); return; }
              b.textContent = `解密中 ${info.percent ? `${Math.round(info.percent)}%` : '…'}`;
              await new Promise(r => setTimeout(r, 700));
            }
            overlay.classList.remove('open');
            const video = $('stageVideo');
            if (video) {
              $('playerTitle').textContent = `${title} · ${ep.title || `第 ${Number(b.dataset.hge) + 1} 集`}`;
              video.src = `/api/hongguo/stream?name=${encodeURIComponent(fname)}`;
              $('playerOverlay').classList.add('open');
              video.play().catch(() => {});
              api.playNote(659.25, 0.1, 'triangle', 0.04);
              if (!ready) api.toast('正在边下边播，请稍候…');
            }
          } catch (_) {
            api.toast('红果分集准备失败');
          } finally {
            b.disabled = false;
            b.textContent = origText;
          }
        };
      });
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">拉取短剧分集失败</div>';
    }
  }

  async function openAnimeEpisodes(sourceId, detailUrl, title) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api) return;
    $('onlineReaderTitle').textContent = `选集播放 · ${title}`;
    body.innerHTML = '<div class="studio-loading">正在解析剧集列表…</div>';
    overlay.classList.add('open');
    try {
      const r = await fetch(`/api/media-source/episodes?sourceId=${encodeURIComponent(sourceId)}&url=${encodeURIComponent(detailUrl)}`);
      const d = await r.json();
      const eps = safeList(d);
      if (!eps.length) {
        body.innerHTML = `<div class="studio-empty">${api.esc(d.msg || '暂未解析到可用剧集')}</div>`;
        return;
      }
      body.innerHTML = `
        <div class="ep-pill-grid">
          ${eps.map((ep, i) => `<button class="ep-pill-btn" data-ei="${i}">${api.esc(ep.title || ep.name || `第 ${i + 1} 集`)}</button>`).join('')}
        </div>
      `;
      body.querySelectorAll('.ep-pill-btn').forEach(btn => {
        btn.onclick = () => {
          const ep = eps[Number(btn.dataset.ei)];
          overlay.classList.remove('open');
          resolveAndPlayOnline(sourceId, ep.url, `${title} · ${ep.title || ep.name || ''}`);
        };
      });
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">获取剧集失败</div>';
    }
  }

  async function resolveAndPlayOnline(sourceId, epUrl, title) {
    const api = S();
    if (!api) return;
    api.toast('正在解析高清流地址…');
    try {
      const r = await fetch(`/api/media-source/resolve?sourceId=${encodeURIComponent(sourceId)}&url=${encodeURIComponent(epUrl)}`);
      const d = await r.json();
      const streamUrl = d && d.code === 0 ? (typeof d.data === 'string' ? d.data : (d.data && (d.data.url || d.data.playUrl || d.data.streamUrl))) : '';
      if (!streamUrl) { api.toast(d.msg || '未解析到可播放流'); return; }
      const video = $('stageVideo');
      if (!video) return;
      $('playerTitle').textContent = title;
      video.src = streamUrl;
      $('playerOverlay').classList.add('open');
      video.play().catch(() => {});
      api.playNote(659.25, 0.12, 'triangle', 0.04);
    } catch (_) {
      api.toast('在线流解析异常');
    }
  }

  // =========================================================================
  // 频道 3：在线漫画 & 轻小说（书桌在读焦点卡 + 跨源搜书 + 护眼内嵌阅读器）
  // =========================================================================
  async function renderReadingTab() {
    const box = $('onlineContent');
    const api = S();
    const [adRes, posRes, cacheRes] = await Promise.all([
      fetch('/api/media-source/reading/adapters').then(r => r.json()).catch(() => null),
      fetch('/api/media-source/reading/positions').then(r => r.json()).catch(() => null),
      fetch('/api/media-source/reading/cache-stats').then(r => r.json()).catch(() => null)
    ]);
    const adapters = safeList(adRes);
    const kindAdapters = adapters.filter(a => (a.kind || 'novel') === oState.readKind);
    const positions = safeList(posRes);
    const cacheInfo = (cacheRes && cacheRes.code === 0 && cacheRes.data) || {};
    let activeAdapter = kindAdapters[0] ? kindAdapters[0].id : '';

    box.innerHTML = `
      <div class="online-command-bar" style="margin-bottom:16px;">
        <div class="online-search-row">
          <div class="ai-mode-switch" style="margin:0;width:210px;flex-shrink:0;">
            <button class="ai-mode-btn ${oState.readKind === 'manga' ? 'active' : ''}" id="readKindManga">在线漫画</button>
            <button class="ai-mode-btn ${oState.readKind === 'novel' ? 'active' : ''}" id="readKindNovel">轻小说</button>
          </div>
          <input class="online-search-inp" id="readSearchInp" placeholder="${oState.readKind === 'manga' ? '搜索漫画名称（多漫源并发检索）…' : '搜索轻小说 / 网文书名或作者…'}">
          <button class="btn-play" id="readSearchBtn" style="height:40px;padding:0 20px;font-size:13px;">跨源搜书</button>
        </div>
        <div class="online-hot-row">
          <span class="online-hot-lbl">实时书源 (${kindAdapters.length})</span>
          ${kindAdapters.map((a, idx) => `<button class="online-hot-chip read-src-chip ${idx === 0 ? 'active' : ''}" data-rad="${api.esc(a.id)}">${api.esc(a.name || a.id)}</button>`).join('')}
          <button class="wall-tool-btn" id="readRefreshCatalogBtn" style="margin-left:auto;height:30px;padding:0 12px;">🔄 强制实时刷新目录</button>
          <button class="wall-tool-btn" id="readClearCacheBtn" style="height:30px;padding:0 12px;" title="清理阅读源目录与章节缓存">清理缓存${cacheInfo.entries ? ` (${cacheInfo.entries})` : ''}</button>
        </div>
      </div>

      <div id="readSearchResults"></div>

      ${positions.length ? `
        <div class="online-section-head"><strong>我的在线书桌 · 最近在读</strong><span>共 ${positions.length} 本 · 点击直接续读上次章节</span></div>
        <div class="reading-desk-grid" style="margin-bottom:22px;">
          ${positions.slice(0, 12).map((p, i) => {
            const pct = Math.round((Number(p.fraction) || 0) * 100);
            return `
              <button class="reading-book-card card-deal-in" data-pi="${i}" style="animation-delay:${i * 35}ms">
                <div class="reading-book-cover">${coverTag(p.cover, p.bookName)}</div>
                <div class="reading-book-info">
                  <span class="release-tag">${api.esc(p.kind === 'manga' ? '漫画' : '小说')} · ${api.esc(p.adapter || '书源')}</span>
                  <strong>${api.esc(p.bookName || '未命名')}</strong>
                  <span class="reading-book-ch">${api.esc(p.chapterName || `第 ${(p.chapterIndex || 0) + 1} 章`)}</span>
                  <div class="progress-track" style="margin-top:auto;"><div class="progress-bar" style="width:${Math.max(4, pct)}%"></div></div>
                </div>
              </button>
            `;
          }).join('')}
        </div>
      ` : ''}

      <div id="readLiveCatalogBox"><div class="studio-loading">正在实时刮取书源最新书单…</div></div>
    `;

    const loadAdapterCatalog = async (adId, force = false) => {
      const catBox = $('readLiveCatalogBox');
      if (!catBox || !adId) { if (catBox) catBox.innerHTML = ''; return; }
      activeAdapter = adId;
      box.querySelectorAll('.read-src-chip').forEach(c => c.classList.toggle('active', c.dataset.rad === adId));
      catBox.innerHTML = `<div class="studio-loading">${force ? '正在强制实时刷新书源目录…' : '正在刮取书源最新榜单…'}</div>`;
      try {
        const d = await fetch(`/api/media-source/reading/catalog?adapter=${encodeURIComponent(adId)}${force ? '&force=1' : ''}`).then(r => r.json());
        const items = safeList(d);
        const adName = (d && d.data && d.data.name) || adId;
        if (!items.length) {
          catBox.innerHTML = `<div class="studio-empty">「${api.esc(adName)}」暂未返回书单，请点击「强制实时刷新目录」或直接上方搜书。</div>`;
          return;
        }
        catBox.innerHTML = `
          <div class="online-section-head"><strong>${api.esc(adName)} · 实时刮取书单</strong><span>共 ${items.length} 本 · 点击进入章节阅读器</span></div>
          <div class="online-card-grid">
            ${items.slice(0, 30).map((b, i) => `
              <div class="online-media-card card-deal-in" data-rcat="${i}" style="animation-delay:${Math.min(i * 18, 240)}ms">
                <div class="online-media-cover">${coverTag(b.cover || b.pic || b.img, b.title || b.name)}</div>
                <div class="online-media-body">
                  <span class="release-tag">${api.esc(adName)}</span>
                  <strong>${api.esc(b.title || b.name)}</strong>
                  <span class="online-media-sub">${api.esc(b.author || b.latest || '点击阅读章节')}</span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
        catBox.querySelectorAll('[data-rcat]').forEach(el => {
          el.onclick = () => {
            const b = items[Number(el.dataset.rcat)];
            openReadingChapters(adId, b.url || b.href, b.title || b.name, oState.readKind, 0);
          };
        });
      } catch (_) {
        catBox.innerHTML = '<div class="studio-empty">书源实时刮取失败，请切换其他书源重试。</div>';
      }
    };

    $('readKindManga').onclick = () => { oState.readKind = 'manga'; renderReadingTab(); };
    $('readKindNovel').onclick = () => { oState.readKind = 'novel'; renderReadingTab(); };
    box.querySelectorAll('.read-src-chip').forEach(ch => {
      ch.onclick = () => loadAdapterCatalog(ch.dataset.rad, false);
    });
    if ($('readRefreshCatalogBtn')) {
      $('readRefreshCatalogBtn').onclick = () => loadAdapterCatalog(activeAdapter, true);
    }
    if ($('readClearCacheBtn')) {
      $('readClearCacheBtn').onclick = async () => {
        await fetch('/api/media-source/reading/cache-clear', { method: 'POST' }).catch(() => {});
        api.toast('已清理阅读源缓存');
        loadAdapterCatalog(activeAdapter, true);
      };
    }
    box.querySelectorAll('[data-pi]').forEach(el => {
      el.onclick = () => {
        const p = positions[Number(el.dataset.pi)];
        openReadingChapters(p.adapter, p.bookUrl, p.bookName, p.kind || oState.readKind, p.chapterIndex || 0);
      };
    });
    if (activeAdapter) loadAdapterCatalog(activeAdapter, false);

    const doReadSearch = async kw => {
      const q = (kw || $('readSearchInp').value).trim();
      if (!q) return;
      $('readSearchInp').value = q;
      const out = $('readSearchResults');
      out.innerHTML = '<div class="studio-loading">正在跨书源检索…</div>';
      try {
        const r = await fetch(`/api/media-source/reading/search?q=${encodeURIComponent(q)}&kind=${oState.readKind}`);
        const d = await r.json();
        const list = safeList(d);
        if (!list.length) { out.innerHTML = `<div class="studio-empty">未搜到「${api.esc(q)}」相关书籍</div>`; return; }
        out.innerHTML = `
          <div class="online-section-head"><strong>书源检索结果</strong><span>共 ${list.length} 本 · 点击翻开目录</span></div>
          <div class="online-card-grid" style="margin-bottom:22px;">
            ${list.slice(0, 24).map((b, i) => `
              <div class="online-media-card card-deal-in" data-rbi="${i}" style="animation-delay:${Math.min(i * 22, 260)}ms">
                <div class="online-media-cover">${coverTag(b.cover, b.title || b.name)}</div>
                <div class="online-media-body">
                  <span class="release-tag">${api.esc(b.adapterName || b.adapter || oState.readKind)}</span>
                  <strong>${api.esc(b.title || b.name)}</strong>
                  <span class="online-media-sub">${api.esc(b.author || b.latest || '点击阅读')}</span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
        out.querySelectorAll('[data-rbi]').forEach(el => {
          el.onclick = () => {
            const b = list[Number(el.dataset.rbi)];
            openReadingChapters(b.adapter, b.url || b.bookUrl, b.title || b.name, oState.readKind, 0);
          };
        });
      } catch (_) { out.innerHTML = '<div class="studio-empty">跨源搜书失败</div>'; }
    };
    $('readSearchBtn').onclick = () => doReadSearch();
    $('readSearchInp').onkeydown = e => { if (e.key === 'Enter') doReadSearch(); };
    box.querySelectorAll('[data-rq]').forEach(b => { b.onclick = () => doReadSearch(b.dataset.rq); });
  }

  async function openReadingChapters(adapter, bookUrl, bookName, kind, jumpIdx = 0) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api) return;
    $('onlineReaderTitle').textContent = `${kind === 'manga' ? '在线漫画' : '在线轻小说'} · ${bookName}`;
    body.innerHTML = '<div class="studio-loading">正在解析全书章节目录…</div>';
    overlay.classList.add('open');
    try {
      const r = await fetch(`/api/media-source/reading/chapters?adapter=${encodeURIComponent(adapter)}&url=${encodeURIComponent(bookUrl)}`);
      const d = await r.json();
      const chapters = safeList(d);
      if (!chapters.length) { body.innerHTML = `<div class="studio-empty">${api.esc(d.msg || '未解析到章节列表')}</div>`; return; }
      oState.readerCtx = { adapter, bookUrl, bookName, kind, chapters, curIdx: Math.min(jumpIdx, chapters.length - 1), reversed: false };
      renderChapterPicker();
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">获取章节目录失败</div>';
    }
  }

  function renderChapterPicker() {
    const api = S();
    const ctx = oState.readerCtx;
    const body = $('onlineReaderBody');
    if (!ctx || !body || !api) return;
    const ordered = ctx.reversed ? ctx.chapters.map((c, idx) => ({ c, idx })).reverse() : ctx.chapters.map((c, idx) => ({ c, idx }));
    body.innerHTML = `
      <div class="reader-toolbar">
        <span>共 <b>${ctx.chapters.length}</b> 章</span>
        <div style="display:flex;gap:8px;">
          <button class="wall-tool-btn" id="rdReverseBtn" style="height:30px;padding:0 12px;">${ctx.reversed ? '切换正序' : '切换倒序'}</button>
          <button class="btn-play" id="rdResumeDirectBtn" style="height:30px;font-size:12px;padding:0 14px;">直达第 ${ctx.curIdx + 1} 章</button>
        </div>
      </div>
      <div class="ep-pill-grid">
        ${ordered.slice(0, 300).map(({ c, idx }) => `
          <button class="ep-pill-btn ${idx === ctx.curIdx ? 'active' : ''}" data-chi="${idx}">${api.esc(c.name || c.title || `第 ${idx + 1} 章`)}</button>
        `).join('')}
      </div>
    `;
    $('rdReverseBtn').onclick = () => { ctx.reversed = !ctx.reversed; renderChapterPicker(); };
    $('rdResumeDirectBtn').onclick = () => openChapterContent(ctx.curIdx);
    body.querySelectorAll('[data-chi]').forEach(b => { b.onclick = () => openChapterContent(Number(b.dataset.chi)); });
  }

  async function openChapterContent(idx) {
    const api = S();
    const ctx = oState.readerCtx;
    const body = $('onlineReaderBody');
    if (!ctx || !body || !api) return;
    const ch = ctx.chapters[idx];
    if (!ch) return;
    ctx.curIdx = idx;
    $('onlineReaderTitle').textContent = `${ctx.bookName} · ${ch.name || ch.title || `第 ${idx + 1} 章`}`;
    body.innerHTML = '<div class="studio-loading">正在加载章节正文…</div>';

    fetch('/api/media-source/reading/position', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adapter: ctx.adapter, bookUrl: ctx.bookUrl, bookName: ctx.bookName, kind: ctx.kind,
        chapterIndex: idx, chapterName: ch.name || ch.title || '', totalChapters: ctx.chapters.length,
        fraction: ctx.chapters.length > 0 ? (idx + 1) / ctx.chapters.length : 0
      })
    }).catch(() => {});

    try {
      const r = await fetch(`/api/media-source/reading/chapter?adapter=${encodeURIComponent(ctx.adapter)}&url=${encodeURIComponent(ch.url)}`);
      const d = await r.json();
      const data = d && d.code === 0 ? d.data : null;
      const navHtml = `
        <div class="reader-toolbar">
          <button class="wall-tool-btn" id="rdBackTocBtn" style="height:30px;padding:0 12px;">← 章节目录</button>
          <div style="display:flex;gap:8px;align-items:center;">
            ${ctx.kind !== 'manga' ? `<button class="wall-tool-btn" id="rdFontDec" style="height:30px;padding:0 10px;">A-</button><button class="wall-tool-btn" id="rdFontInc" style="height:30px;padding:0 10px;">A+</button>` : ''}
            <button class="wall-tool-btn" id="rdPrevBtn" style="height:30px;padding:0 12px;" ${idx <= 0 ? 'disabled' : ''}>上一章</button>
            <button class="btn-play" id="rdNextBtn" style="height:30px;font-size:12px;padding:0 14px;" ${idx >= ctx.chapters.length - 1 ? 'disabled' : ''}>下一章</button>
          </div>
        </div>
      `;
      if (data && Array.isArray(data.images) && data.images.length) {
        body.innerHTML = `${navHtml}<div class="reader-manga-stream">${data.images.map(u => `<img src="${api.esc(proxyCover(u))}" loading="lazy" alt="">`).join('')}</div>`;
      } else {
        const text = (data && (data.text || data.content)) || (d && d.msg) || '本章暂无正文内容';
        body.innerHTML = `${navHtml}<article class="reader-novel-prose" id="readerNovelProse" style="font-size:${oState.novelFontSize}px;">${api.esc(text).replace(/\n+/g, '</p><p>')}</article>`;
      }
      body.scrollTop = 0;
      $('rdBackTocBtn').onclick = renderChapterPicker;
      if ($('rdFontDec')) $('rdFontDec').onclick = () => { oState.novelFontSize = Math.max(13, oState.novelFontSize - 2); if ($('readerNovelProse')) $('readerNovelProse').style.fontSize = oState.novelFontSize + 'px'; };
      if ($('rdFontInc')) $('rdFontInc').onclick = () => { oState.novelFontSize = Math.min(26, oState.novelFontSize + 2); if ($('readerNovelProse')) $('readerNovelProse').style.fontSize = oState.novelFontSize + 'px'; };
      if ($('rdPrevBtn') && idx > 0) $('rdPrevBtn').onclick = () => openChapterContent(idx - 1);
      if ($('rdNextBtn') && idx < ctx.chapters.length - 1) $('rdNextBtn').onclick = () => openChapterContent(idx + 1);
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">章节正文加载失败</div>';
    }
  }

  // =========================================================================
  // 频道 4：Galgame 榜 & 二次元百科 / GameKee（焦点头条 + 全部可点击展开档案）
  // =========================================================================
  async function renderAcgTab() {
    const box = $('onlineContent');
    const api = S();
    const [galRes, gkRes] = await Promise.all([
      fetch('/api/galgame/rank').then(r => r.json()).catch(() => null),
      fetch('/api/gamekee/games').then(r => r.json()).catch(() => null)
    ]);
    const gals = safeList(galRes);
    const games = safeList(gkRes);
    const heroGal = gals[0] || null;

    box.innerHTML = `
      <div class="online-command-bar" style="margin-bottom:18px;">
        <div class="online-search-row">
          <span class="online-search-ic">${IC.search}</span>
          <input class="online-search-inp" id="wikiSearchInp" placeholder="检索萌娘 / 次元百科词条（输入角色、声优或作品名）…">
          <button class="btn-play" id="wikiSearchBtn" style="height:40px;padding:0 20px;font-size:13px;">查百科</button>
        </div>
      </div>
      <div id="wikiResultsBox"></div>

      ${heroGal ? `
        <div class="online-focal-card" style="margin-bottom:20px;">
          <div class="online-focal-art">${coverTag(heroGal.cover || heroGal.img, heroGal.title || heroGal.name)}</div>
          <div class="online-focal-info">
            <div class="eyebrow-pill">GALGAME RANK #1 · 热门榜首</div>
            <h3>${api.esc(heroGal.title || heroGal.name)}</h3>
            <p class="online-focal-desc">${api.esc(heroGal.titleJp || heroGal.brand || '点击展开完整作品档案与可用资源检索。')}</p>
            <div class="online-focal-acts">
              <button class="btn-play" id="galHeroDetailBtn" style="height:36px;font-size:12px;padding:0 18px;">展开作品档案 →</button>
            </div>
          </div>
        </div>
      ` : ''}

      <div class="online-section-head"><strong>Galgame 热门排行榜</strong><span>共 ${gals.length} 部 · 点击查看详情与资源</span></div>
      ${gals.length ? `
        <div class="online-card-grid" style="margin-bottom:24px;">
          ${gals.slice(0, 18).map((g, i) => `
            <div class="online-media-card card-deal-in" data-gi="${i}" style="animation-delay:${Math.min(i * 25, 280)}ms">
              <div class="online-media-cover">${coverTag(g.cover || g.img, g.title || g.name)}</div>
              <div class="online-media-body">
                <span class="release-tag">#${i + 1} · ${api.esc(g.source || 'Galgame')}</span>
                <strong>${api.esc(g.title || g.name)}</strong>
                <span class="online-media-sub">${api.esc(g.titleJp || g.brand || '点击查看档案')}</span>
              </div>
            </div>
          `).join('')}
        </div>
      ` : '<div class="studio-empty" style="margin-bottom:20px;">Galgame 榜单暂未返回数据</div>'}

      <div class="online-section-head"><strong>GameKee 攻略站游戏索引</strong><span>共 ${games.length} 款 · 点击浏览站内攻略文章</span></div>
      ${games.length ? `
        <div class="online-chip-wall">
          ${games.slice(0, 36).map((gm, i) => `
            <button class="online-game-pill" data-gki="${i}">
              ${gm.icon ? `<img src="${api.esc(proxyCover(gm.icon))}" alt="">` : ''}
              <span>${api.esc(gm.name || gm.title)}</span>
            </button>
          `).join('')}
        </div>
      ` : '<div class="studio-empty">GameKee 攻略目录暂未加载</div>'}
    `;

    if ($('galHeroDetailBtn') && heroGal) $('galHeroDetailBtn').onclick = () => openGalgameDetail(heroGal);
    box.querySelectorAll('[data-gi]').forEach(el => {
      el.onclick = () => openGalgameDetail(gals[Number(el.dataset.gi)]);
    });
    box.querySelectorAll('[data-gki]').forEach(el => {
      el.onclick = () => openGamekeeArticles(games[Number(el.dataset.gki)]);
    });

    const doWiki = async () => {
      const q = $('wikiSearchInp').value.trim();
      if (!q) return;
      $('wikiResultsBox').innerHTML = '<div class="studio-loading">正在翻阅次元百科…</div>';
      const d = await fetch(`/api/wiki/search?q=${encodeURIComponent(q)}`).then(r => r.json()).catch(() => null);
      const list = safeList(d);
      $('wikiResultsBox').innerHTML = list.length ? `
        <div class="online-wiki-list">
          ${list.slice(0, 10).map((w, i) => `
            <button class="online-wiki-row" data-wi="${i}">
              <strong>${api.esc(w.title || w.name)}</strong>
              <span>${api.esc(w.snippet || w.source || '点击阅读词条正文 →')}</span>
            </button>
          `).join('')}
        </div>
      ` : `<div class="studio-empty" style="margin-bottom:16px;">未找到「${api.esc(q)}」百科词条</div>`;
      $('wikiResultsBox').querySelectorAll('[data-wi]').forEach(btn => {
        btn.onclick = () => openWikiPage(list[Number(btn.dataset.wi)].title || list[Number(btn.dataset.wi)].name);
      });
    };
    $('wikiSearchBtn').onclick = doWiki;
    $('wikiSearchInp').onkeydown = e => { if (e.key === 'Enter') doWiki(); };
  }

  async function openGalgameDetail(g) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api || !g) return;
    $('onlineReaderTitle').textContent = `Galgame 档案 · ${g.title || g.name}`;
    body.innerHTML = '<div class="studio-loading">正在拉取作品完整档案…</div>';
    overlay.classList.add('open');
    try {
      const d = await fetch(`/api/galgame/detail?source=${encodeURIComponent(g.source || 'inari')}&id=${encodeURIComponent(g.id)}`).then(r => r.json()).catch(() => null);
      const info = (d && d.code === 0 && d.data) || g;
      body.innerHTML = `
        <div class="online-focal-card" style="margin-bottom:16px;">
          <div class="online-focal-art">${coverTag(info.cover || g.cover, info.title || g.title)}</div>
          <div class="online-focal-info">
            <div class="eyebrow-pill">${api.esc(g.source || 'GALGAME')}</div>
            <h3>${api.esc(info.title || g.title)}</h3>
            <p class="online-focal-desc">${api.esc(info.description || info.intro || info.titleJp || '暂无简介')}</p>
            <div class="online-focal-acts">
              <button class="btn-play" id="galResBtn" style="height:34px;font-size:12px;padding:0 16px;">检索可用资源</button>
            </div>
          </div>
        </div>
        <div id="galResBox"></div>
      `;
      if ($('galResBtn')) $('galResBtn').onclick = async () => {
        $('galResBox').innerHTML = '<div class="studio-loading">正在检索资源链接…</div>';
        const rr = await fetch(`/api/galgame/resources?source=${encodeURIComponent(g.source || 'inari')}&id=${encodeURIComponent(g.id)}`).then(r => r.json()).catch(() => null);
        const list = safeList(rr);
        $('galResBox').innerHTML = list.length ? list.map(r => `
          <div class="console-list-row">
            <strong>${api.esc(r.title || r.name || '资源')}</strong>
            ${r.url ? `<a class="wall-tool-btn" href="${api.esc(r.url)}" target="_blank" style="text-decoration:none;height:30px;">打开 →</a>` : ''}
          </div>
        `).join('') : '<div class="studio-empty">暂未返回直连资源</div>';
      };
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">加载作品档案失败</div>';
    }
  }

  async function openGamekeeArticles(gm) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api || !gm) return;
    $('onlineReaderTitle').textContent = `GameKee 攻略站 · ${gm.name}`;
    body.innerHTML = '<div class="studio-loading">正在加载站内攻略文章…</div>';
    overlay.classList.add('open');
    try {
      const d = await fetch(`/api/gamekee/articles?gameId=${encodeURIComponent(gm.id || '')}`).then(r => r.json()).catch(() => null);
      const list = safeList(d);
      body.innerHTML = list.length ? `
        <div class="online-wiki-list">
          ${list.slice(0, 24).map(a => `
            <a class="online-wiki-row" href="${api.esc(a.url || `https://www.gamekee.com/${gm.alias || ''}/${a.id || ''}.html`)}" target="_blank" style="text-decoration:none;">
              <strong>${api.esc(a.title || a.name)}</strong>
              <span>${api.esc(a.summary || a.updateTime || a.date || '打开攻略 →')}</span>
            </a>
          `).join('')}
        </div>
      ` : `<div class="studio-empty">暂未拉取到最新文章，<a href="https://www.gamekee.com/${api.esc(gm.alias || '')}" target="_blank" style="color:var(--accent);">前往 GameKee 主页 →</a></div>`;
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">读取 GameKee 攻略失败</div>';
    }
  }

  async function openWikiPage(title) {
    const api = S();
    const overlay = $('onlineReaderOverlay');
    const body = $('onlineReaderBody');
    if (!overlay || !body || !api) return;
    $('onlineReaderTitle').textContent = `次元百科 · ${title}`;
    body.innerHTML = '<div class="studio-loading">正在读取百科正文…</div>';
    overlay.classList.add('open');
    try {
      const d = await fetch(`/api/wiki/page?title=${encodeURIComponent(title)}`).then(r => r.json()).catch(() => null);
      const data = d && d.code === 0 ? d.data : null;
      const txt = (data && (data.extract || data.content || data.text || data.summary)) || '暂未获取到词条正文';
      body.innerHTML = `<article class="reader-novel-prose">${api.esc(txt).replace(/\n+/g, '</p><p>')}</article>`;
    } catch (_) {
      body.innerHTML = '<div class="studio-empty">加载百科词条失败</div>';
    }
  }

  // =========================================================================
  // 频道 5：BT 磁力 & Bangumi 追番同步
  // =========================================================================
  async function renderBtBgmTab() {
    const box = $('onlineContent');
    const api = S();
    const bgmRes = await fetch('/api/bangumi/status').then(r => r.json()).catch(() => null);
    const bgm = (bgmRes && bgmRes.data) || {};

    box.innerHTML = `
      <div class="vault-mid-split">
        <section class="vault-darkroom-card">
          <div class="vault-panel-head">
            <strong>BT 磁力聚合搜片台</strong>
            <span class="console-badge">支持夸克离线</span>
          </div>
          <div class="online-search-row" style="margin-bottom:12px;">
            <span class="online-search-ic">${IC.search}</span>
            <input class="online-search-inp" id="btSearchInp" placeholder="输入番名、字幕组或番号搜索 BT 磁力…">
            <button class="btn-play" id="btSearchBtn" style="height:40px;padding:0 18px;font-size:13px;">搜索磁力</button>
          </div>
          <div id="btResultsBox" class="console-list" style="max-height:360px;"><div style="font-size:12px;color:var(--muted);padding:10px 0;">输入关键词检索多源磁力，支持一键复制磁链或直接发射至夸克离线下载。</div></div>
        </section>

        <section class="vault-rescue-card" id="bgmPassportCard">
          <div class="vault-panel-head">
            <strong>Bangumi 追番双向同步护照</strong>
            <span class="console-badge">${bgm.connected || bgm.hasToken ? '已连接' : '待绑定'}</span>
          </div>
          <div class="console-metrics-box">
            ${bgm.connected || bgm.hasToken
              ? `当前已连接 Bangumi 账号（模式：<b>${api.esc(bgm.mode || 'Token')}</b>），可随时双向同步在看番剧与评分。`
              : '尚未绑定 Bangumi 账号，可在原版工作台配置 Bangumi Token / OAuth 后一键同步。'}
          </div>
          <div class="console-actions-row">
            <button class="btn-play" id="bgmSyncBtn" style="height:36px;font-size:12px;padding:0 18px;gap:6px;">${IC.sync}<span>立即双向同步</span></button>
            <button class="wall-tool-btn" id="bgmPullBtn">↓ 仅拉取收藏</button>
          </div>
        </section>
      </div>
    `;

    const doBt = async () => {
      const q = $('btSearchInp').value.trim();
      if (!q) return;
      $('btResultsBox').innerHTML = '<div class="studio-loading">正在检索多源磁力…</div>';
      const d = await fetch(`/api/bt/search?q=${encodeURIComponent(q)}`).then(r => r.json()).catch(() => null);
      const list = safeList(d);
      if (!list.length) { $('btResultsBox').innerHTML = `<div class="studio-empty">未搜到「${api.esc(q)}」的磁力资源</div>`; return; }
      $('btResultsBox').innerHTML = list.slice(0, 20).map((it, i) => `
        <div class="console-list-row">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${api.esc(it.title || it.name)}</div>
            <div style="font-size:11px;color:var(--muted);">${api.esc(it.size || '')} · ${api.esc(it.source || '')} ${it.date ? `· ${api.esc(it.date)}` : ''}</div>
          </div>
          <button class="wall-tool-btn" style="height:28px;padding:0 10px;" data-btcopy="${i}">复制磁链</button>
          <button class="wall-tool-btn" style="height:28px;padding:0 10px;" data-btquark="${i}">夸克离线</button>
        </div>
      `).join('');
      $('btResultsBox').querySelectorAll('[data-btcopy]').forEach(b => {
        b.onclick = () => {
          const mag = list[Number(b.dataset.btcopy)].magnet || list[Number(b.dataset.btcopy)].url || '';
          const rect = b.getBoundingClientRect();
          api.spawnBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 12, ['#e5c690', '#9cd4a5'], 4);
          if (mag && navigator.clipboard) navigator.clipboard.writeText(mag).then(() => api.toast('已复制磁力链接'));
        };
      });
      $('btResultsBox').querySelectorAll('[data-btquark]').forEach(b => {
        b.onclick = async () => {
          const it = list[Number(b.dataset.btquark)];
          const r = await fetch('/api/bt/quark-offline', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: it.magnet || it.url, title: it.title || it.name })
          }).then(x => x.json()).catch(() => ({ code: -1 }));
          api.toast(r.code === 0 ? '已推送至夸克离线任务' : (r.msg || '夸克离线提交失败'));
        };
      });
    };
    $('btSearchBtn').onclick = doBt;
    $('btSearchInp').onkeydown = e => { if (e.key === 'Enter') doBt(); };

    $('bgmSyncBtn').onclick = async () => {
      api.playNote(587.33, 0.08, 'triangle', 0.04);
      api.toast('正在与 Bangumi 双向同步…');
      const r = await fetch('/api/bangumi/sync', { method: 'POST' }).then(x => x.json()).catch(() => ({ code: -1 }));
      api.toast(r.msg || (r.code === 0 ? 'Bangumi 同步完成' : '同步失败'));
    };
    $('bgmPullBtn').onclick = async () => {
      const r = await fetch('/api/bangumi/pull', { method: 'POST' }).then(x => x.json()).catch(() => ({ code: -1 }));
      api.toast(r.msg || (r.code === 0 ? '已拉取 Bangumi 收藏' : '拉取失败'));
    };
  }

  // =========================================================================
  // 频道 6：云盘 & 远程片源（夸克近期 17 个文件 + Jellyfin + Kmoe 搜漫）
  // =========================================================================
  async function renderCloudTab() {
    const box = $('onlineContent');
    const api = S();
    const [qRes, qRecentRes, jfRes, kmoeRes] = await Promise.all([
      fetch('/api/cloud/quark/check-login').then(r => r.json()).catch(() => null),
      fetch('/api/cloud/quark/recent').then(r => r.json()).catch(() => null),
      fetch('/api/jellyfin/status').then(r => r.json()).catch(() => null),
      fetch('/api/cloud/kmoe/hot').then(r => r.json()).catch(() => null)
    ]);

    const qLogged = !!(qRes && qRes.code === 0 && qRes.data && (qRes.data.loggedIn || qRes.data.sessionValid));
    const qRecent = safeList(qRecentRes);
    const jfOk = !!(jfRes && jfRes.code === 0 && jfRes.data && (jfRes.data.connected || jfRes.data.configured));
    const kmoeList = safeList(kmoeRes);

    box.innerHTML = `
      <div class="vault-mid-split" style="margin-bottom:20px;">
        <section class="vault-darkroom-card">
          <div class="vault-panel-head">
            <strong>夸克网盘 & 云端阅读器</strong>
            <span class="console-badge">${qLogged ? '会话有效' : '未登录'}</span>
          </div>
          <div class="console-metrics-box">
            ${qLogged ? '夸克网盘已连接，可直接在线阅读云端 EPUB/PDF 与串流视频。' : `当前未登录夸克（仍保留 ${qRecent.length} 条近期云端访问记录），打开云端阅读器可扫码登录。`}
          </div>
          <div class="console-actions-row">
            <a class="btn-play" href="cloud-reader.html" target="_blank" style="text-decoration:none;height:34px;font-size:12px;padding:0 18px;">打开云端阅读器 →</a>
          </div>
        </section>

        <section class="vault-rescue-card">
          <div class="vault-panel-head">
            <strong>Jellyfin / Emby 远程媒体库</strong>
            <span class="console-badge">${jfOk ? '已配置' : '未配置'}</span>
          </div>
          <div class="console-metrics-box">
            ${jfOk ? '远程媒体服务器已就绪，点击下方按钮立即拉取远程片库。' : '尚未配置 Jellyfin 服务器地址与 API Key，可在原版工作台设置。'}
          </div>
          <div class="console-actions-row">
            <button class="wall-tool-btn" id="jfBrowseBtn">拉取远程媒体列表</button>
          </div>
        </section>
      </div>

      ${qRecent.length ? `
        <div class="online-section-head"><strong>夸克近期云端文档与漫画</strong><span>共 ${qRecent.length} 项 · 点击直达云端阅读器</span></div>
        <div class="console-list" style="margin-bottom:20px;">
          ${qRecent.slice(0, 12).map(f => `
            <a class="console-list-row" href="cloud-reader.html?fid=${encodeURIComponent(f.fid || '')}" target="_blank" style="text-decoration:none;color:inherit;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${api.esc(f.name || '未命名文件')}</div>
                <div style="font-size:11px;color:var(--muted);">夸克云盘 · 点击在云端阅读器打开</div>
              </div>
              <span class="wall-enter-chip">打开 →</span>
            </a>
          `).join('')}
        </div>
      ` : ''}

      <div id="jfItemsBox"></div>

      ${kmoeList.length ? `
        <div class="online-section-head" style="margin-top:16px;"><strong>Kmoe 热门云端漫画</strong><span>${kmoeList.length} 本</span></div>
        <div class="online-card-grid">
          ${kmoeList.slice(0, 18).map(b => `
            <a class="online-media-card" href="cloud-reader.html" target="_blank" style="text-decoration:none;color:inherit;">
              <div class="online-media-cover">${coverTag(b.cover || b.img, b.title || b.name)}</div>
              <div class="online-media-body">
                <span class="release-tag">Kmoe</span>
                <strong>${api.esc(b.title || b.name)}</strong>
                <span class="online-media-sub">${api.esc(b.author || '打开云端阅读')}</span>
              </div>
            </a>
          `).join('')}
        </div>
      ` : ''}
    `;

    if ($('jfBrowseBtn')) {
      $('jfBrowseBtn').onclick = async () => {
        $('jfItemsBox').innerHTML = '<div class="studio-loading">正在拉取 Jellyfin 媒体库…</div>';
        const d = await fetch('/api/jellyfin/items').then(r => r.json()).catch(() => null);
        const list = safeList(d);
        $('jfItemsBox').innerHTML = list.length ? `
          <div class="online-card-grid" style="margin-bottom:16px;">
            ${list.slice(0, 20).map(it => `
              <div class="online-media-card">
                <div class="online-media-cover">${coverTag(it.poster || it.cover, it.title || it.Name)}</div>
                <div class="online-media-body"><span class="release-tag">Jellyfin</span><strong>${api.esc(it.title || it.Name)}</strong></div>
              </div>
            `).join('')}
          </div>
        ` : `<div class="studio-empty" style="margin-bottom:16px;">${api.esc((d && d.msg) || 'Jellyfin 暂无返回项目')}</div>`;
      };
    }
  }

  // =========================================================================
  // 内嵌影院播放器 · 弹幕引擎（在线匹配 + 本地剧场实时发射持久化弹幕）
  // =========================================================================
  let dmOn = false;
  let dmList = [];
  let dmCursor = 0;

  function localDmKey() {
    const title = ($('playerTitle') && $('playerTitle').textContent) || 'default';
    return 'orika_local_dm_' + title.slice(0, 48);
  }

  function loadLocalDm() {
    try { return JSON.parse(localStorage.getItem(localDmKey()) || '[]'); }
    catch (_) { return []; }
  }

  function spawnDanmakuBullet(text, isSelf = false) {
    const layer = $('playerDanmakuLayer');
    if (!layer || !text) return;
    const span = document.createElement('span');
    span.className = `dm-bullet${isSelf ? ' self-dm' : ''}`;
    span.textContent = text;
    span.style.top = `${8 + (Math.floor(Math.random() * 7)) * 11}%`;
    layer.appendChild(span);
    setTimeout(() => span.remove(), 7600);
  }

  async function toggleDanmaku() {
    const api = S();
    const btn = $('playerDanmakuBtn');
    const layer = $('playerDanmakuLayer');
    const composer = $('playerDmComposer');
    const statusEl = $('playerDmStatus');
    if (!btn || !layer) return;

    dmOn = !dmOn;
    btn.classList.toggle('active', dmOn);
    if (composer) composer.classList.toggle('show', dmOn);
    layer.innerHTML = '';
    if (!dmOn) {
      if (statusEl) statusEl.textContent = '';
      return;
    }

    const localSaved = loadLocalDm();
    dmList = [...localSaved];
    dmCursor = 0;
    if (statusEl) statusEl.textContent = '弹幕已开启 · 正在匹配在线弹幕库…';

    const title = ($('playerTitle') && $('playerTitle').textContent) || '';
    try {
      const st = await fetch('/api/danmaku/status').then(r => r.json()).catch(() => null);
      const configured = !!(st && st.code === 0 && st.data && st.data.configured);
      if (!configured) {
        if (statusEl) statusEl.textContent = `本地剧场弹幕已就绪（${localSaved.length} 条）· 可直接发射弹幕`;
        api && api.toast('弹幕已开启（本地剧场模式，可随时输入发射）');
        return;
      }
      const mr = await fetch('/api/danmaku/match', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: title, title })
      }).then(r => r.json());
      const epId = mr && mr.code === 0 && mr.data ? (mr.data.episodeId || (mr.data.matches && mr.data.matches[0] && mr.data.matches[0].episodeId)) : null;
      if (!epId) {
        if (statusEl) statusEl.textContent = `本地剧场弹幕已就绪（${localSaved.length} 条）`;
        api && api.toast('未命中在线弹幕库，已切换本地剧场弹幕模式');
        return;
      }
      const cr = await fetch(`/api/danmaku/comments?episodeId=${encodeURIComponent(epId)}`).then(r => r.json());
      dmList = [...safeList(cr), ...localSaved].sort((a, b) => (a.time || 0) - (b.time || 0));
      dmCursor = 0;
      if (statusEl) statusEl.textContent = `已装填 ${dmList.length} 条弹幕`;
      api && api.toast(`已装填 ${dmList.length} 条弹幕`);
    } catch (_) {
      if (statusEl) statusEl.textContent = `本地剧场弹幕已就绪（${localSaved.length} 条）`;
    }
  }

  function sendLocalDanmaku() {
    const api = S();
    const inp = $('playerDmInput');
    const video = $('stageVideo');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    if (!dmOn) toggleDanmaku();
    const t = video ? Number(video.currentTime || 0) : 0;
    const list = loadLocalDm();
    list.push({ time: t, text, self: true });
    try { localStorage.setItem(localDmKey(), JSON.stringify(list.slice(-120))); } catch (_) {}
    dmList.push({ time: t, text, self: true });
    spawnDanmakuBullet(text, true);
    api && api.playNote(783.99, 0.06, 'triangle', 0.03);
  }

  function initControls() {
    const ov = $('onlineReaderOverlay');
    if (ov) {
      ov.onclick = e => { if (e.target.id === 'onlineReaderOverlay') ov.classList.remove('open'); };
      if ($('closeOnlineReaderBtn')) $('closeOnlineReaderBtn').onclick = () => ov.classList.remove('open');
    }
    if ($('playerDanmakuBtn')) $('playerDanmakuBtn').onclick = toggleDanmaku;
    if ($('playerDmSendBtn')) $('playerDmSendBtn').onclick = sendLocalDanmaku;
    if ($('playerDmInput')) $('playerDmInput').onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Enter') sendLocalDanmaku();
    };
    const video = $('stageVideo');
    if (video) {
      video.addEventListener('seeked', () => { dmCursor = 0; });
      video.addEventListener('timeupdate', () => {
        if (!dmOn || !dmList.length) return;
        const t = video.currentTime;
        while (dmCursor < dmList.length && (dmList[dmCursor].time || 0) <= t) {
          const item = dmList[dmCursor++];
          if (t - (item.time || 0) > 2.2) continue;
          spawnDanmakuBullet(item.text || item.m || '', !!item.self);
        }
      });
    }
  }

  window.ORIKA_ONLINE = {
    renderOnline,
    openChannel,
    openReadingBook: openReadingChapters,
    openBiliActionDrawer,
    openHongguoEpisodes,
    openAnimeEpisodes,
    searchAnimeAndOpen,
    initControls
  };
})();

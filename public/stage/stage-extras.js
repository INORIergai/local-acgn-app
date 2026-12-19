/* ==========================================================================
   ORIKA Stage v15 · 剧场进阶扩展模块
   1. 观影随笔便签（真实持久化 /api/movie/note/:id + 折纸飞入海报动效）
   2. 作品档案详情 & 元数据快编（真实持久化 /api/movie/update/:id）
   3. 高清封面赏析灯箱（原比例无损查看 + 滚轮缩放 + 左右切换）
   4. 快捷键指令速查台（按 ? 唤出）
   ========================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  let activeMovie = null;
  let lbScale = 1;

  function getApi() {
    return window.ORIKA_STAGE || null;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return '未知';
    const gb = n / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    return `${(n / (1024 * 1024)).toFixed(0)} MB`;
  }

  function formatTimeStr(ts) {
    if (!ts) return '未记录';
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return String(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  // ===== 1. 观影随笔便签（A+B=C：保存时便签纸飞折入海报） =====
  function openNoteModal(movie) {
    const api = getApi();
    const overlay = $('noteModalOverlay');
    if (!api || !overlay || !movie) return;
    activeMovie = movie;
    $('noteModalTitle').textContent = `观影随笔 · ${movie.title || movie.fileName}`;
    const ta = $('noteModalInput');
    ta.value = movie.note || '';
    overlay.classList.add('open');
    setTimeout(() => ta.focus(), 40);
  }

  async function saveNote() {
    const api = getApi();
    const overlay = $('noteModalOverlay');
    const ta = $('noteModalInput');
    if (!api || !activeMovie || !ta) return;
    const text = ta.value.trim();
    const panel = overlay.querySelector('.stage-modal-panel');
    const fromRect = panel ? panel.getBoundingClientRect() : null;

    try {
      const r = await fetch(`/api/movie/note/${activeMovie.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: text })
      });
      const d = await r.json();
      if (d.code !== 0) {
        api.toast(d.msg || '保存随笔失败');
        return;
      }
      activeMovie.note = text;
      overlay.classList.remove('open');

      // A + B = C：和纸便签折飞入右侧海报
      const box = $('stagePosterBox');
      if (text && fromRect && box && api.launchProjectile) {
        const b = box.getBoundingClientRect();
        api.playNote(523.25, 0.08, 'triangle', 0.04);
        api.launchProjectile(fromRect.left + fromRect.width / 2, fromRect.top + fromRect.height / 2, b.left + b.width / 2, b.top + b.height / 2, {
          dur: 0.36,
          glyph: '✎',
          color: '#ffe6a3',
          trailColor: '#e5c690',
          burstColors: ['#fff4d6', '#e5c690'],
          fontSize: 22,
          onHit: () => {
            box.classList.remove('catch-hit');
            void box.offsetWidth;
            box.classList.add('catch-hit');
            api.playNote(783.99, 0.14, 'triangle', 0.05);
          }
        });
      }
      if (api.refreshHero) api.refreshHero();
      api.toast(text ? '✎ 随笔已夹入片盒' : '已清空随笔');
    } catch (_) {
      api.toast('保存随笔失败');
    }
  }

  // ===== 2. 作品档案详情 & 元数据快编 =====
  function openInfoModal(movie, startEdit = false) {
    const api = getApi();
    const overlay = $('infoModalOverlay');
    const body = $('infoModalBody');
    if (!api || !overlay || !body || !movie) return;
    activeMovie = movie;
    $('infoModalTitle').textContent = startEdit ? '编辑作品元数据' : '作品完整档案';

    if (!startEdit) {
      body.innerHTML = `
        <div class="info-spec-grid">
          <div class="info-spec-item"><span>片名</span><strong>${api.esc(movie.title || movie.fileName)}</strong></div>
          <div class="info-spec-item"><span>番号 / 编号</span><strong>${api.esc(movie.avid || '—')}</strong></div>
          <div class="info-spec-item"><span>制作商</span><strong>${api.esc(movie.producer || '—')}</strong></div>
          <div class="info-spec-item"><span>所属系列</span><strong>${api.esc(movie.serial || '—')}</strong></div>
          <div class="info-spec-item"><span>导演</span><strong>${api.esc(movie.director || '—')}</strong></div>
          <div class="info-spec-item"><span>发行日期</span><strong>${api.esc(movie.releaseDate || '—')}</strong></div>
          <div class="info-spec-item"><span>文件体积</span><strong>${formatBytes(movie.fileSize)}</strong></div>
          <div class="info-spec-item"><span>累计播放</span><strong>${Number(movie.playCount || 0)} 次</strong></div>
          <div class="info-spec-item"><span>最近观看</span><strong>${formatTimeStr(movie.lastPlayTime)}</strong></div>
          <div class="info-spec-item"><span>本地路径</span><strong class="info-path-val" title="${api.esc(movie.filePath || '')}">${api.esc(movie.filePath || '—')}</strong></div>
        </div>
        ${movie.overview || movie.plot ? `<div class="info-overview-box">${api.esc(movie.overview || movie.plot)}</div>` : ''}
        <div class="info-stills-wrap" id="infoStillsWrap"></div>
        <div class="modal-foot-row" style="flex-wrap:wrap;justify-content:space-between;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn-play" id="switchToEditBtn" style="height:34px;font-size:12px;padding:0 16px;">✎ 编辑元数据</button>
            <button class="btn-soft" id="infoCoverStudioBtn" style="height:34px;font-size:12px;">🖼 换封面</button>
            <button class="btn-soft" id="infoRescrapeBtn" style="height:34px;font-size:12px;">↻ 增量重刮</button>
            <button class="btn-soft" id="infoRenameBtn" style="height:34px;font-size:12px;">重命名</button>
            <button class="btn-soft" id="copyPathBtn" style="height:34px;font-size:12px;">复制路径</button>
          </div>
          <button class="btn-soft danger-soft" id="infoDeleteBtn" style="height:34px;font-size:12px;">移出片库</button>
        </div>
      `;
      fetch(`/api/movie/stills/${movie.id}`).then(r => r.json()).then(d => {
        const sw = $('infoStillsWrap');
        const list = (d && d.code === 0 && Array.isArray(d.data)) ? d.data.slice(0, 8) : [];
        if (!sw || !list.length) return;
        sw.innerHTML = `<div class="info-stills-title">剧照预览</div><div class="info-stills-strip">${list.map(u => {
          const url = typeof u === 'string' ? u : (u.url || u.src || '');
          return url ? `<img src="${api.esc(url)}" loading="lazy" alt="剧照">` : '';
        }).join('')}</div>`;
      }).catch(() => {});
      $('switchToEditBtn').onclick = () => openInfoModal(movie, true);
      $('infoCoverStudioBtn').onclick = () => {
        overlay.classList.remove('open');
        if (window.ORIKA_STUDIO) window.ORIKA_STUDIO.openCoverStudio(movie);
      };
      $('infoRescrapeBtn').onclick = async () => {
        const btn = $('infoRescrapeBtn');
        btn.disabled = true;
        btn.textContent = '↻ 刮削中…';
        const box = $('stagePosterBox');
        if (box) box.classList.add('poster-scanning');
        api.playNote(523.25, 0.08, 'triangle', 0.04);
        try {
          const r = await fetch(`/api/movie/rescrape/${movie.id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'merge' })
          });
          const d = await r.json();
          api.toast(d.msg || '已启动增量重刮，稍后自动刷新');
          setTimeout(async () => {
            if (box) box.classList.remove('poster-scanning');
            const dr = await fetch(`/api/movie/${movie.id}`).then(x => x.json()).catch(() => null);
            if (dr && dr.code === 0 && dr.data) Object.assign(movie, dr.data, { _detailLoaded: true });
            if (api.refreshHero) api.refreshHero();
          }, 2600);
        } catch (_) {
          if (box) box.classList.remove('poster-scanning');
          api.toast('触发重刮失败');
        } finally {
          btn.disabled = false;
          btn.textContent = '↻ 增量重刮';
        }
      };
      $('infoRenameBtn').onclick = async () => {
        const nextName = prompt('输入新的文件名称（不含扩展名）：', (movie.fileName || movie.title || '').replace(/\.[^.]+$/, ''));
        if (!nextName || !nextName.trim()) return;
        try {
          const r = await fetch(`/api/movie/${movie.id}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newName: nextName.trim() })
          });
          const d = await r.json();
          if (d.code === 0) {
            if (d.data && d.data.fileName) movie.fileName = d.data.fileName;
            if (d.data && d.data.filePath) movie.filePath = d.data.filePath;
            api.toast('文件已重命名');
            openInfoModal(movie, false);
          } else {
            api.toast(d.msg || '重命名失败');
          }
        } catch (_) { api.toast('重命名请求失败'); }
      };
      $('copyPathBtn').onclick = () => {
        if (movie.filePath && navigator.clipboard) {
          navigator.clipboard.writeText(movie.filePath).then(() => api.toast('已复制本地路径')).catch(() => {});
        }
      };
      let delArmed = false;
      $('infoDeleteBtn').onclick = async () => {
        const btn = $('infoDeleteBtn');
        if (!delArmed) {
          delArmed = true;
          btn.textContent = '确认移出？';
          setTimeout(() => { delArmed = false; if (btn) btn.textContent = '移出片库'; }, 3500);
          return;
        }
        try {
          const r = await fetch(`/api/movie/${movie.id}`, { method: 'DELETE' });
          const d = await r.json();
          if (d.code === 0) {
            overlay.classList.remove('open');
            api.toast('已从片库移出该记录');
            if (api.reloadLibrary) api.reloadLibrary();
          } else {
            api.toast(d.msg || '移出失败');
          }
        } catch (_) { api.toast('移出请求失败'); }
      };
    } else {
      body.innerHTML = `
        <div class="edit-form-grid">
          <label class="edit-field"><span>作品标题</span><input id="efTitle" value="${api.esc(movie.title || '')}"></label>
          <label class="edit-field"><span>发行日期</span><input id="efRelease" value="${api.esc(movie.releaseDate || '')}" placeholder="YYYY-MM-DD"></label>
          <label class="edit-field"><span>制作商</span><input id="efProducer" value="${api.esc(movie.producer || '')}"></label>
          <label class="edit-field"><span>所属系列</span><input id="efSerial" value="${api.esc(movie.serial || '')}"></label>
          <label class="edit-field"><span>导演</span><input id="efDirector" value="${api.esc(movie.director || '')}"></label>
          <label class="edit-field full"><span>剧情简介</span><textarea id="efOverview" rows="4">${api.esc(movie.overview || movie.plot || '')}</textarea></label>
        </div>
        <div class="modal-foot-row">
          <button class="btn-play" id="saveEditBtn" style="height:36px;font-size:12px;padding:0 20px;">保存并同步</button>
          <button class="btn-soft" id="cancelEditBtn" style="height:36px;font-size:12px;">返回档案</button>
        </div>
      `;
      $('cancelEditBtn').onclick = () => openInfoModal(movie, false);
      $('saveEditBtn').onclick = async () => {
        const payload = {
          title: $('efTitle').value.trim(),
          releaseDate: $('efRelease').value.trim(),
          producer: $('efProducer').value.trim(),
          serial: $('efSerial').value.trim(),
          director: $('efDirector').value.trim(),
          overview: $('efOverview').value.trim()
        };
        try {
          const r = await fetch(`/api/movie/update/${movie.id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const d = await r.json();
          if (d.code !== 0) {
            api.toast(d.msg || '保存失败');
            return;
          }
          Object.assign(movie, payload);
          overlay.classList.remove('open');
          if (api.refreshHero) api.refreshHero();
          api.playNote(659.25, 0.12, 'triangle', 0.045);
          api.toast('元数据已更新并同步');
        } catch (_) {
          api.toast('保存元数据失败');
        }
      };
    }

    overlay.classList.add('open');
  }

  // ===== 3. 高清封面赏析灯箱（原比例无损 + 滚轮缩放 + 左右切换） =====
  function openLightbox(movie) {
    const api = getApi();
    const overlay = $('posterLightbox');
    const stage = $('lightboxStage');
    if (!api || !overlay || !stage || !movie) return;
    lbScale = 1;
    $('lightboxTitle').textContent = `${movie.title || movie.fileName}${movie.avid ? ` · ${movie.avid}` : ''}`;
    stage.innerHTML = api.renderPosterImg(movie, 'id="lightboxImg"');
    const img = $('lightboxImg');
    if (img) img.style.transform = 'scale(1)';
    overlay.classList.add('open');
    api.playNote(523.25, 0.07, 'sine', 0.03);
  }

  function closeLightbox() {
    const overlay = $('posterLightbox');
    if (overlay) overlay.classList.remove('open');
  }

  // ===== 4. 快捷键指令速查台 =====
  function toggleShortcutsModal() {
    const overlay = $('shortcutsOverlay');
    if (!overlay) return;
    overlay.classList.toggle('open');
  }

  function initControls() {
    const noteOv = $('noteModalOverlay');
    if (noteOv) {
      noteOv.onclick = e => { if (e.target.id === 'noteModalOverlay') noteOv.classList.remove('open'); };
      $('closeNoteModalBtn').onclick = () => noteOv.classList.remove('open');
      $('saveNoteBtn').onclick = saveNote;
    }

    const infoOv = $('infoModalOverlay');
    if (infoOv) {
      infoOv.onclick = e => { if (e.target.id === 'infoModalOverlay') infoOv.classList.remove('open'); };
      $('closeInfoModalBtn').onclick = () => infoOv.classList.remove('open');
    }

    const lbOv = $('posterLightbox');
    if (lbOv) {
      lbOv.onclick = e => { if (e.target.id === 'posterLightbox' || e.target.id === 'lightboxStage') closeLightbox(); };
      $('closeLightboxBtn').onclick = closeLightbox;
      lbOv.addEventListener('wheel', e => {
        if (!lbOv.classList.contains('open')) return;
        e.preventDefault();
        const img = $('lightboxImg');
        if (!img) return;
        lbScale = Math.min(2.6, Math.max(0.75, lbScale + (e.deltaY < 0 ? 0.14 : -0.14)));
        img.style.transform = `scale(${lbScale.toFixed(2)})`;
      }, { passive: false });
      $('lbPrevBtn').onclick = () => {
        const api = getApi();
        if (api && api.stepHero) { api.stepHero(-1); const cur = api.getCurrentMovie(); if (cur) openLightbox(cur); }
      };
      $('lbNextBtn').onclick = () => {
        const api = getApi();
        if (api && api.stepHero) { api.stepHero(1); const cur = api.getCurrentMovie(); if (cur) openLightbox(cur); }
      };
    }

    const scOv = $('shortcutsOverlay');
    if (scOv) {
      scOv.onclick = e => { if (e.target.id === 'shortcutsOverlay') scOv.classList.remove('open'); };
      $('closeShortcutsBtn').onclick = () => scOv.classList.remove('open');
    }
  }

  window.ORIKA_EXTRAS = {
    openNoteModal,
    openInfoModal,
    openLightbox,
    closeLightbox,
    toggleShortcutsModal,
    initControls
  };
})();

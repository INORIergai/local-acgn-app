/* ==========================================================================
   ORIKA Stage v25–v27 · 十二重境主题博物画廊 + 画质滤镜台 + 票根工坊 + 剧场玩具室
   ========================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const S = () => window.ORIKA_STAGE || null;

  const THEMES = [
    // 东方纸墨 & 艺境
    { id: 'r-paper', group: '东方纸墨与艺境', name: '纸雕 · Papercut', mode: '亮纸', bg: '#F4EFE6', ink: '#26221E', acc: '#B05524', acc2: '#52735F', bd: 'rgba(176,85,36,0.35)', sig: '四层硬边折纸阴影 + 右上折角纸雕 + 悬停纵向剥离', particle: 'origami' },
    { id: 'r1-song', group: '东方纸墨与艺境', name: '宋韵 · Song', mode: '亮纸', bg: '#F3F0E6', ink: '#222B27', acc: '#2E634B', acc2: '#B0362A', bd: 'rgba(46,99,75,0.42)', sig: '立轴绫裱框 + 天青朱砂双细线 + 雅集朱印，零模糊投影', particle: 'petal' },
    { id: 'r3-mucha', group: '东方纸墨与艺境', name: '慕夏 · Mucha', mode: '亮纸', bg: '#F4EEE1', ink: '#25313B', acc: '#9E4B40', acc2: '#C99B41', bd: 'rgba(201,155,65,0.48)', sig: '新艺术运动米金底 + 海报背后鎏金拱门光环', particle: 'star4' },
    { id: 'm3-claude', group: '东方纸墨与艺境', name: '暖笺 · Claude', mode: '亮纸', bg: '#F4EDE2', ink: '#1E1C1B', acc: '#B54E22', acc2: '#8F6A28', bd: 'rgba(181,78,34,0.35)', sig: '羊皮书页压实纸边，书房沉静质感与衬线排版', particle: 'mote' },
    { id: 'm7-qwen', group: '东方纸墨与艺境', name: '墨霄 · Qwen', mode: '亮纸', bg: '#F6F3EE', ink: '#212547', acc: '#495CC7', acc2: '#9E7822', bd: 'rgba(73,92,199,0.35)', sig: '宣纸紫靛晕影与淡金描边，清朗书卷气', particle: 'petal' },
    // 光影影棚 & 锋芒
    { id: 'm9-minimax', group: '光影影棚与锋芒', name: '影棚 · MiniMax', mode: '亮纸', bg: '#FAF4F0', ink: '#282224', acc: '#C4454D', acc2: '#F08C4B', bd: 'rgba(240,140,75,0.45)', sig: 'REC 取景框 + 35mm 胶片齿孔导轨 + 场记斜纹咔嗒平移', particle: 'projector' },
    { id: 'm5-grok', group: '光影影棚与锋芒', name: '锐刃 · Grok', mode: '暗境', bg: '#0D0C0F', ink: '#F6F0E8', acc: '#E0485A', acc2: '#D9AE52', bd: 'rgba(224,72,90,0.52)', sig: '2px 锐角战术框 + 120ms 顶缘刀锋横劈，黑金暗红压迫感', particle: 'laser' },
    { id: 'm8-glm', group: '光影影棚与锋芒', name: '黑曜 · GLM', mode: '亮纸', bg: '#F1F3F7', ink: '#14151A', acc: '#2156E0', acc2: '#14151A', bd: 'rgba(20,21,26,0.28)', sig: '28px 精密制图蓝图网格 + 等宽工业档案形制', particle: 'crosshair' },
    // 深海星穹 & 剧场云境
    { id: 'twilight', group: '深海星穹与云境', name: '暮蓝剧场 · Stage', mode: '暗境', bg: '#151923', ink: '#E6E9F0', acc: '#D8B474', acc2: '#7EA2D6', bd: 'rgba(216,180,116,0.38)', sig: 'ORIKA 剧场原配低饱和暮蓝与香槟金，35mm 放映光束', particle: 'projector' },
    { id: 'm1-deepseek', group: '深海星穹与云境', name: '鲸渊 · DeepSeek', mode: '暗境', bg: '#0D1527', ink: '#F2F6FC', acc: '#6E98F2', acc2: '#E6BE58', bd: 'rgba(110,152,242,0.42)', sig: '双层声呐同心雷达环 + 深海生物冷光气泡', particle: 'bubble' },
    { id: 'm4-gemini', group: '深海星穹与云境', name: '棱镜 · Gemini', mode: '暗境', bg: '#131630', ink: '#F6F5FF', acc: '#A698FF', acc2: '#F08AD0', bd: 'rgba(166,152,255,0.48)', sig: '午夜星紫双光谱棱镜折射边，左蓝紫右粉金', particle: 'prism' },
    { id: 'm6-kimi', group: '深海星穹与云境', name: '朔月 · Kimi', mode: '暗境', bg: '#0D1224', ink: '#F5F7FC', acc: '#74B4FF', acc2: '#D29BFF', bd: 'rgba(116,180,255,0.42)', sig: '月之暗面寒夜蓝与银灰冷边，星辉静水深流', particle: 'star4' },
    { id: 'm2-gpt', group: '深海星穹与云境', name: '云境 · GPT', mode: '亮纸', bg: '#F3F3FA', ink: '#1D1F2E', acc: '#4A69D4', acc2: '#7C5FD4', bd: 'rgba(74,105,212,0.36)', sig: '零重力云雾白紫，大圆角柔光弥散晕边', particle: 'mote' }
  ];

  let activeThemeId = localStorage.getItem('orika_stage_palette') || 'twilight';
  let particlesOn = localStorage.getItem('orika_stage_particles') !== '0';

  function getThemeMeta(id) {
    return THEMES.find(t => t.id === id) || THEMES.find(t => t.id === 'twilight');
  }

  function applyTheme(id, originEl = null, silent = false) {
    const meta = getThemeMeta(id);
    activeThemeId = meta.id;
    const commit = () => {
      const mode = meta.mode === '亮纸' ? 'light' : 'dark';
      document.documentElement.dataset.palette = meta.id;
      document.documentElement.dataset.v4skin = meta.id;
      document.documentElement.dataset.themeMode = mode;
      localStorage.setItem('orika_stage_palette', meta.id);
      const btn = $('paletteBtn');
      if (btn) btn.textContent = `主题：${meta.name.split(' · ')[0]}`;
      resetParticlesForTheme(meta);
    };

    if (!silent && document.startViewTransition && originEl) {
      const r = originEl.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const endR = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      const vt = document.startViewTransition(commit);
      vt.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endR}px at ${x}px ${y}px)`] },
          { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
        );
      }).catch(() => {});
    } else {
      commit();
    }

    if (!silent) {
      const api = S();
      if (api) {
        api.playNote(meta.mode === '暗境' ? 392 : 587.33, 0.09, 'triangle', 0.04);
        api.playNote(meta.mode === '暗境' ? 523.25 : 783.99, 0.14, 'sine', 0.035, 0.05);
        api.toast(`已切换至「${meta.name}」`);
      }
    }
  }

  // ===== v25 · 十二重境主题博物画廊 =====
  function openThemeAtelier() {
    const ov = $('themeAtelierOverlay');
    const body = $('themeAtelierScroll');
    if (!ov || !body) return;
    const groups = [...new Set(THEMES.map(t => t.group))];
    body.innerHTML = groups.map(g => {
      const list = THEMES.filter(t => t.group === g);
      return `
        <div>
          <div class="theme-group-head">${g}（${list.length}）</div>
          <div class="theme-specimen-grid">
            ${list.map(t => `
              <button class="theme-specimen-card ${t.id === activeThemeId ? 'active' : ''}" data-tid="${t.id}"
                style="--t-bg:${t.bg};--t-ink:${t.ink};--t-acc:${t.acc};--t-bd:${t.bd}">
                <div class="ts-top">
                  <span class="ts-swatches">
                    <span class="ts-dot" style="background:${t.acc}"></span>
                    <span class="ts-dot" style="background:${t.acc2}"></span>
                  </span>
                  <span class="ts-mode-tag">${t.id === activeThemeId ? '使用中' : t.mode}</span>
                </div>
                <div class="ts-name">${t.name}</div>
                <div class="ts-sig">${t.sig}</div>
              </button>
            `).join('')}
          </div>
        </div>
      `;
    }).join('');

    const ptBtn = $('themeParticlesToggle');
    if (ptBtn) {
      ptBtn.textContent = particlesOn ? '✦ 主题氛围微粒：开' : '✦ 主题氛围微粒：关';
      ptBtn.onclick = () => {
        particlesOn = !particlesOn;
        localStorage.setItem('orika_stage_particles', particlesOn ? '1' : '0');
        ptBtn.textContent = particlesOn ? '✦ 主题氛围微粒：开' : '✦ 主题氛围微粒：关';
        const meta = getThemeMeta(activeThemeId);
        if (particlesOn) {
          resetParticlesForTheme(meta);
          S() && S().toast(`已开启主题氛围微粒 · ${meta.name.split(' · ')[0]}`);
        } else {
          stopAmbientParticles();
          S() && S().toast('已关闭主题氛围微粒');
        }
      };
    }

    body.querySelectorAll('.theme-specimen-card').forEach(btn => {
      btn.onclick = () => {
        applyTheme(btn.dataset.tid, btn, false);
        ov.classList.remove('open');
      };
    });
    ov.classList.add('open');
  }

  // ===== v28 · 主题原生氛围微粒引擎（z-index: 15 可见层，每套主题独立物理语言） =====
  let ambParticles = [];
  let ambRaf = 0;
  let ambKind = 'projector';
  let ambThemeMeta = null;

  function stopAmbientParticles() {
    if (ambRaf) { cancelAnimationFrame(ambRaf); ambRaf = 0; }
    const canvas = $('ambientFxCanvas');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.style.display = 'none';
    }
  }

  function resetParticlesForTheme(meta) {
    const canvas = $('ambientFxCanvas');
    if (!canvas) return;
    ambThemeMeta = meta || getThemeMeta(activeThemeId);
    if (!particlesOn) { stopAmbientParticles(); return; }
    canvas.style.display = 'block';
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    ambKind = (ambThemeMeta && ambThemeMeta.particle) || 'projector';
    const count = ambKind === 'origami' ? 18 : (ambKind === 'laser' ? 16 : 32);
    ambParticles = Array.from({ length: count }, (_, i) => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: ambKind === 'origami' ? (7 + Math.random() * 8)
        : ambKind === 'petal' ? (4.5 + Math.random() * 4.5)
        : ambKind === 'bubble' ? (4 + Math.random() * 7)
        : ambKind === 'prism' ? (6 + Math.random() * 8)
        : ambKind === 'star4' ? (3.5 + Math.random() * 5)
        : ambKind === 'laser' ? (26 + Math.random() * 42)
        : ambKind === 'crosshair' ? (5 + Math.random() * 4)
        : (2.2 + Math.random() * 3.8),
      vx: ambKind === 'laser' ? (2.6 + Math.random() * 2.4)
        : ambKind === 'petal' ? (0.35 + Math.random() * 0.45)
        : (Math.random() - 0.5) * 0.42,
      vy: ambKind === 'bubble' ? -(0.45 + Math.random() * 0.65)
        : ambKind === 'petal' ? (0.38 + Math.random() * 0.45)
        : ambKind === 'origami' ? (0.18 + Math.random() * 0.32)
        : ambKind === 'laser' ? -(0.4 + Math.random() * 0.5)
        : ((Math.random() - 0.5) * 0.28),
      a: 0.36 + Math.random() * 0.38,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.022,
      phase: Math.random() * Math.PI * 2,
      alt: i % 2 === 0,
      kind: ambKind,
      c1: (ambThemeMeta && ambThemeMeta.acc) || '#d8b474',
      c2: (ambThemeMeta && ambThemeMeta.acc2) || '#7ea2d6'
    }));
    if (!ambRaf) ambRaf = requestAnimationFrame(tickAmbientParticles);
  }

  function tickAmbientParticles() {
    const canvas = $('ambientFxCanvas');
    if (!canvas || !particlesOn) { ambRaf = 0; return; }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 影棚 / 暮蓝剧场：左上角 35mm 放映机斜向丁达尔光束
    if (ambKind === 'projector' && ambThemeMeta) {
      const grad = ctx.createLinearGradient(0, 0, canvas.width * 0.62, canvas.height * 0.72);
      const isDark = ambThemeMeta.mode === '暗境';
      grad.addColorStop(0, isDark ? 'rgba(216,180,116,0.13)' : 'rgba(240,140,75,0.13)');
      grad.addColorStop(0.55, isDark ? 'rgba(216,180,116,0.035)' : 'rgba(196,69,77,0.04)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(canvas.width * 0.28, 0);
      ctx.lineTo(canvas.width * 0.85, canvas.height);
      ctx.lineTo(canvas.width * 0.12, canvas.height);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    for (const p of ambParticles) {
      p.phase += 0.022;
      p.rot += p.vrot;
      p.x += p.vx + Math.sin(p.phase) * (p.kind === 'petal' || p.kind === 'origami' ? 0.45 : 0.16);
      p.y += p.vy;
      const pad = 40;
      if (p.x < -pad) p.x = canvas.width + pad;
      if (p.x > canvas.width + pad) p.x = -pad;
      if (p.y < -pad) p.y = canvas.height + pad;
      if (p.y > canvas.height + pad) p.y = -pad;

      const alpha = p.a * (0.65 + 0.35 * Math.sin(p.phase * 1.3));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = alpha;
      const col = p.alt ? p.c1 : p.c2;

      if (p.kind === 'origami') {
        // 纸雕：立体折纸菱形（左亮右暗折痕 + 纸张硬投影）
        const s = p.r;
        ctx.fillStyle = 'rgba(38,34,30,0.14)';
        ctx.beginPath();
        ctx.moveTo(2, -s + 3); ctx.lineTo(s * 0.72 + 2, 3); ctx.lineTo(2, s + 3); ctx.lineTo(-s * 0.72 + 2, 3);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.lineTo(s * 0.72, 0); ctx.lineTo(0, s); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#FBF8F1';
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.lineTo(-s * 0.72, 0); ctx.lineTo(0, s); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      } else if (p.kind === 'petal') {
        // 宋韵 / 墨霄：缓落金桂花瓣
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r, p.r * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'bubble') {
        // 鲸渊：深海发光气泡 + 高光月牙
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(0, 0, p.r, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath(); ctx.arc(-p.r * 0.3, -p.r * 0.3, Math.max(1.2, p.r * 0.22), 0, Math.PI * 2); ctx.fill();
      } else if (p.kind === 'star4') {
        // 慕夏 / 朔月：鎏金四角星芒
        const s = p.r;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.quadraticCurveTo(0, 0, s, 0);
        ctx.quadraticCurveTo(0, 0, 0, s);
        ctx.quadraticCurveTo(0, 0, -s, 0);
        ctx.quadraticCurveTo(0, 0, 0, -s);
        ctx.closePath(); ctx.fill();
      } else if (p.kind === 'prism') {
        // 棱镜：旋转双色折射三角
        const s = p.r;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.lineTo(s * 0.86, s * 0.6); ctx.lineTo(-s * 0.86, s * 0.6); ctx.closePath();
        ctx.stroke();
      } else if (p.kind === 'laser') {
        // 锐刃：斜向绯红/金锋高速光痕
        ctx.rotate(-0.2);
        const lg = ctx.createLinearGradient(-p.r, 0, p.r, 0);
        lg.addColorStop(0, 'rgba(0,0,0,0)');
        lg.addColorStop(0.5, col);
        lg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.strokeStyle = lg;
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(-p.r, 0); ctx.lineTo(p.r, 0); ctx.stroke();
      } else if (p.kind === 'crosshair') {
        // 黑曜：精密制图十字准星
        const s = p.r;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(-s, 0); ctx.lineTo(s, 0); ctx.moveTo(0, -s); ctx.lineTo(0, s); ctx.stroke();
      } else {
        // 放映机尘埃 / 柔光微粒
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(0, 0, p.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    ambRaf = requestAnimationFrame(tickAmbientParticles);
  }

  window.addEventListener('resize', () => {
    if (particlesOn) resetParticlesForTheme(getThemeMeta(activeThemeId));
  });

  // ===== v26 · 私人放映票根工坊（Canvas 实时印制复古实体票根 + 撕票动效） =====
  function openTicketWorkshop() {
    const api = S();
    const m = api && api.getCurrentMovie ? api.getCurrentMovie() : null;
    if (!m) { api && api.toast('当前主舞台暂无作品可印制票根'); return; }
    const ov = $('ticketModalOverlay');
    const canvas = $('ticketCanvas');
    if (!ov || !canvas) return;
    canvas.classList.remove('torn');
    ov.classList.add('open');
    drawCinemaTicket(canvas, m);

    if ($('tearTicketBtn')) {
      $('tearTicketBtn').onclick = () => {
        canvas.classList.toggle('torn');
        api && api.playNote(220, 0.08, 'sawtooth', 0.03);
        api && api.playNote(659.25, 0.1, 'triangle', 0.04, 0.06);
        api && api.toast('咔嚓！已为你检票撕角，祝观影愉快');
      };
    }
    if ($('downloadTicketBtn')) {
      $('downloadTicketBtn').onclick = () => {
        try {
          const a = document.createElement('a');
          a.href = canvas.toDataURL('image/png');
          a.download = `ORIKA-Ticket-${String(m.title || 'cinema').replace(/[\\/:*?"<>|]/g, '').slice(0, 28)}.png`;
          a.click();
          api && api.toast('票根 PNG 已保存到本地下载目录');
        } catch (_) {
          api && api.toast('导出票根失败（可能受跨域海报限制）');
        }
      };
    }
  }

  function drawCinemaTicket(canvas, m) {
    const meta = getThemeMeta(activeThemeId);
    const W = 720, H = 310;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const isDark = meta.mode === '暗境';

    // 1. 票纸底色与切角锯齿
    ctx.fillStyle = isDark ? '#181C28' : '#FBF7EE';
    ctx.fillRect(0, 0, W, H);

    // 2. 顶部与底部装饰色带
    ctx.fillStyle = meta.acc;
    ctx.fillRect(0, 0, W, 10);
    ctx.fillRect(0, H - 8, W, 8);

    // 3. 外细框（宋韵/复古票券感）
    ctx.strokeStyle = meta.acc;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14, 22, W - 28, H - 42);
    ctx.globalAlpha = 1;

    // 4. 撕票虚线（右侧 x=545）
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.28)' : 'rgba(40,32,24,0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(545, 22);
    ctx.lineTo(545, H - 20);
    ctx.stroke();
    ctx.restore();

    // 左右半圆撕口
    ctx.fillStyle = isDark ? '#0B0E16' : '#E6E0D3';
    [0, H].forEach(cy => {
      ctx.beginPath();
      ctx.arc(545, cy, 14, 0, Math.PI * 2);
      ctx.fill();
    });

    // 5. 左侧海报框 + 信息排布
    const px = 30, py = 38, pw = 152, ph = 228;
    ctx.fillStyle = isDark ? '#252B3E' : '#EAE2D2';
    ctx.fillRect(px, py, pw, ph);

    const drawTextAndStamp = () => {
      const tx = 204;
      ctx.fillStyle = meta.acc;
      ctx.font = '700 12px "Microsoft YaHei", sans-serif';
      ctx.fillText(`ORIKA PRIVATE CINEMA · ${meta.name.toUpperCase()}`, tx, 56);

      ctx.fillStyle = isDark ? '#F5F7FC' : '#221E1A';
      ctx.font = '700 24px "Songti SC", "Microsoft YaHei", serif';
      const title = String(m.title || m.fileName || '未命名影片');
      const line1 = title.slice(0, 14);
      const line2 = title.length > 14 ? title.slice(14, 28) + (title.length > 28 ? '…' : '') : '';
      ctx.fillText(line1, tx, 94);
      if (line2) ctx.fillText(line2, tx, 124);

      const yMeta = line2 ? 156 : 136;
      ctx.fillStyle = isDark ? '#A7B4CE' : '#655A4E';
      ctx.font = '13px "Microsoft YaHei", sans-serif';
      const now = new Date();
      const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}  ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      ctx.fillText(`场次时间：${dateStr}`, tx, yMeta);
      ctx.fillText(`放映厅座：VIP 01 厅 · 07 排 09 座`, tx, yMeta + 24);
      if (m.rating) ctx.fillText(`馆长评定：${'★'.repeat(Math.min(5, Math.round(m.rating)))} (${m.rating}★)`, tx, yMeta + 48);
      if (m.note) {
        ctx.fillStyle = meta.acc;
        ctx.font = 'italic 12.5px "Microsoft YaHei", sans-serif';
        ctx.fillText(`“${String(m.note).slice(0, 24)}”`, tx, yMeta + 74);
      }

      // 副券（右侧）
      ctx.fillStyle = meta.acc;
      ctx.font = '700 13px "Microsoft YaHei", sans-serif';
      ctx.fillText('ADMIT ONE', 566, 60);
      ctx.fillStyle = isDark ? '#E6E9F0' : '#26221E';
      ctx.font = '700 26px Consolas, monospace';
      ctx.fillText('07-09', 566, 102);
      ctx.fillStyle = isDark ? '#9BA8C2' : '#6C6258';
      ctx.font = '11.5px "Microsoft YaHei", sans-serif';
      ctx.fillText(m._isOnline ? '在线直看席' : '典藏胶片席', 566, 128);

      // 条形码装饰
      ctx.fillStyle = isDark ? '#D8E0F0' : '#2A2520';
      let bx = 566;
      for (let i = 0; i < 24; i++) {
        const bw = (i * 7 + title.length) % 3 === 0 ? 3 : 1.5;
        ctx.fillRect(bx, 165, bw, 76);
        bx += bw + 2.5;
      }
      ctx.font = '10px Consolas, monospace';
      ctx.fillText(`NO.${String(m.id || '0000').slice(0, 10).toUpperCase()}`, 566, 258);
    };

    drawTextAndStamp();
    const api = S();
    const posterUrl = api && api.getPosterUrl ? api.getPosterUrl(m) : '';
    if (posterUrl) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(px, py, pw, ph);
        ctx.clip();
        const scale = Math.max(pw / img.naturalWidth, ph / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        ctx.drawImage(img, px + (pw - dw) / 2, py + (ph - dh) / 2, dw, dh);
        ctx.restore();
      };
      img.src = posterUrl;
    }
  }

  // ===== v26 · 内嵌播放器画质滤镜 / 截帧 / A-B 循环 =====
  const pfxState = { preset: 'none', bright: 100, contrast: 100, sat: 100, loopA: null, loopB: null };

  function applyVideoFilter() {
    const v = $('stageVideo');
    if (!v) return;
    let extra = '';
    if (pfxState.preset === 'film') extra = ' sepia(0.18) contrast(1.06)';
    else if (pfxState.preset === 'cyber') extra = ' hue-rotate(-14deg) saturate(1.22) contrast(1.08)';
    else if (pfxState.preset === 'noir') extra = ' grayscale(1) contrast(1.18)';
    else if (pfxState.preset === 'anime') extra = ' contrast(1.10) saturate(1.26)';
    v.style.filter = `brightness(${pfxState.bright}%) contrast(${pfxState.contrast}%) saturate(${pfxState.sat}%)${extra}`;
  }

  function initPlayerCinemaFx() {
    const btn = $('playerFxBtn');
    const pop = $('playerFxPopover');
    const video = $('stageVideo');
    if (!btn || !pop || !video) return;

    btn.onclick = e => {
      e.stopPropagation();
      pop.classList.toggle('open');
    };
    pop.querySelectorAll('.pfx-preset-btn').forEach(b => {
      b.onclick = () => {
        pfxState.preset = b.dataset.preset;
        pop.querySelectorAll('.pfx-preset-btn').forEach(x => x.classList.toggle('active', x === b));
        applyVideoFilter();
      };
    });
    const bindSlider = (id, valId, key) => {
      const el = $(id);
      if (!el) return;
      el.oninput = () => {
        pfxState[key] = Number(el.value);
        if ($(valId)) $(valId).textContent = `${pfxState[key]}%`;
        applyVideoFilter();
      };
    };
    bindSlider('pfxBright', 'pfxBrightVal', 'bright');
    bindSlider('pfxContrast', 'pfxContrastVal', 'contrast');
    bindSlider('pfxSat', 'pfxSatVal', 'sat');

    if ($('pfxResetBtn')) {
      $('pfxResetBtn').onclick = () => {
        Object.assign(pfxState, { preset: 'none', bright: 100, contrast: 100, sat: 100 });
        if ($('pfxBright')) $('pfxBright').value = 100;
        if ($('pfxContrast')) $('pfxContrast').value = 100;
        if ($('pfxSat')) $('pfxSat').value = 100;
        if ($('pfxBrightVal')) $('pfxBrightVal').textContent = '100%';
        if ($('pfxContrastVal')) $('pfxContrastVal').textContent = '100%';
        if ($('pfxSatVal')) $('pfxSatVal').textContent = '100%';
        pop.querySelectorAll('.pfx-preset-btn').forEach(x => x.classList.toggle('active', x.dataset.preset === 'none'));
        applyVideoFilter();
      };
    }

    if ($('pfxSnapBtn')) {
      $('pfxSnapBtn').onclick = () => {
        const api = S();
        if (!video.videoWidth) { api && api.toast('请等画面开始播放后再截帧'); return; }
        try {
          const c = document.createElement('canvas');
          c.width = video.videoWidth;
          c.height = video.videoHeight;
          const ctx = c.getContext('2d');
          ctx.filter = video.style.filter || 'none';
          ctx.drawImage(video, 0, 0, c.width, c.height);
          const a = document.createElement('a');
          a.href = c.toDataURL('image/png');
          a.download = `ORIKA-Frame-${Date.now()}.png`;
          a.click();
          api && api.playNote(880, 0.06, 'sine', 0.04);
          api && api.toast('📸 当前剧场高清帧已保存');
        } catch (_) {
          api && api.toast('当前远程流不允许直接导出画布帧');
        }
      };
    }

    const updateAbLabel = () => {
      const el = $('pfxAbStatus');
      if (!el) return;
      if (pfxState.loopA != null && pfxState.loopB != null) {
        el.textContent = `循环中 ${pfxState.loopA.toFixed(1)}s → ${pfxState.loopB.toFixed(1)}s`;
      } else if (pfxState.loopA != null) {
        el.textContent = `已定起点 A=${pfxState.loopA.toFixed(1)}s`;
      } else {
        el.textContent = 'A-B 循环未开启';
      }
    };
    if ($('pfxSetABtn')) $('pfxSetABtn').onclick = () => { pfxState.loopA = video.currentTime; if (pfxState.loopB != null && pfxState.loopB <= pfxState.loopA) pfxState.loopB = null; updateAbLabel(); };
    if ($('pfxSetBBtn')) $('pfxSetBBtn').onclick = () => { if (pfxState.loopA == null) pfxState.loopA = Math.max(0, video.currentTime - 5); pfxState.loopB = video.currentTime; updateAbLabel(); };
    if ($('pfxClearAbBtn')) $('pfxClearAbBtn').onclick = () => { pfxState.loopA = null; pfxState.loopB = null; updateAbLabel(); };
    video.addEventListener('timeupdate', () => {
      if (pfxState.loopA != null && pfxState.loopB != null && pfxState.loopB > pfxState.loopA && video.currentTime >= pfxState.loopB) {
        video.currentTime = pfxState.loopA;
      }
    });
  }

  // ===== v27 · 今夜心情特调（无用但极有灵魂的物理选片调酒台） =====
  const COCKTAILS = {
    chill: { name: '「桂花乌龙金菲士」', recipe: '冷萃乌龙 60ml · 金酒 30ml · 桂花蜜与苏打气泡', vibe: '微醺放空 · 慢节奏松弛感' },
    hype: { name: '「红宝石尼格罗尼」', recipe: '烈性金酒 30ml · 金巴利 30ml · 甜味美思 + 烤橙皮', vibe: '肾上腺素 · 高能热血节奏' },
    heal: { name: '「白桃乌托邦莫吉托」', recipe: '白桃果泥 40ml · 鲜薄荷叶 · 气泡水与青柠角', vibe: '治愈发呆 · 温柔轻松日常' },
    mystery: { name: '「午夜威士忌烟熏酸」', recipe: '波本威士忌 45ml · 柠檬汁 20ml · 迷迭香烟熏杯壁', vibe: '深夜猎奇 · 暗黑悬疑氛围' }
  };

  function openMoodCocktail() {
    const ov = $('cocktailOverlay');
    const res = $('cocktailResultBox');
    if (!ov || !res) return;
    res.innerHTML = '<div style="text-align:center;color:var(--muted);font-size:12.5px;padding:10px 0;">选一种此刻的心情，摇一杯专属观影特调并为你锁定今夜主角</div>';
    ov.classList.add('open');
    ov.querySelectorAll('.cocktail-mood-btn').forEach(btn => {
      btn.onclick = () => {
        const api = S();
        const ck = COCKTAILS[btn.dataset.mood] || COCKTAILS.chill;
        // 冰块叮当物理音效
        if (api) {
          api.playNote(1174.66, 0.05, 'sine', 0.035);
          api.playNote(1396.91, 0.05, 'sine', 0.03, 0.07);
          api.playNote(1046.5, 0.08, 'triangle', 0.035, 0.14);
        }
        res.innerHTML = `<div style="text-align:center;padding:18px;font-size:14px;"><span class="cocktail-shaker-anim">🍸</span> 正在为你摇晃调制 ${ck.name}…</div>`;
        setTimeout(() => {
          const items = Array.from(document.querySelectorAll('#filmstrip .strip-item'));
          const idx = items.length ? Math.floor(Math.random() * items.length) : -1;
          const pickedEl = idx >= 0 ? items[idx] : null;
          const title = pickedEl ? (pickedEl.querySelector('.strip-title')?.textContent || '今夜神秘主角') : '当前主舞台主角';
          const imgSrc = pickedEl ? (pickedEl.querySelector('img')?.src || '') : '';
          res.innerHTML = `
            <div class="cocktail-result-card">
              <div class="cocktail-result-art">${imgSrc ? `<img src="${imgSrc}" alt="">` : '<div class="poster-fallback">🍸</div>'}</div>
              <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;">
                <div style="font-size:11.5px;color:var(--accent);font-weight:700;">${ck.vibe}</div>
                <strong style="font-size:16px;">${ck.name}</strong>
                <div style="font-size:12px;color:var(--muted);">配方：${ck.recipe}</div>
                <div style="font-size:13px;margin-top:2px;">佐酒片目：<strong>《${title}》</strong></div>
                <div style="display:flex;gap:8px;margin-top:6px;">
                  <button class="btn-play" id="cocktailGoStageBtn" style="height:34px;font-size:12px;padding:0 16px;">送上主舞台 →</button>
                  <button class="btn-soft" id="cocktailTicketBtn" style="height:34px;font-size:12px;">🎫 顺手印票根</button>
                </div>
              </div>
            </div>
          `;
          if ($('cocktailGoStageBtn')) {
            $('cocktailGoStageBtn').onclick = () => {
              if (pickedEl) pickedEl.click();
              ov.classList.remove('open');
              api && api.toast(`🍸 干杯！已为你送上《${title}》`);
            };
          }
          if ($('cocktailTicketBtn')) {
            $('cocktailTicketBtn').onclick = () => {
              if (pickedEl) pickedEl.click();
              ov.classList.remove('open');
              setTimeout(openTicketWorkshop, 120);
            };
          }
        }, 480);
      };
    });
  }

  // ===== v27 · 右下角可折叠放映室时钟 & 护眼观影番茄钟 =====
  let pomoEndAt = 0;
  function initCinemaClock() {
    const pill = $('clockPillBtn');
    const drawer = $('clockDrawer');
    const pillText = $('clockPillText');
    const bigTime = $('clockBigTime');
    const pomoStatus = $('clockPomoStatus');
    if (!pill || !drawer) return;

    pill.onclick = () => drawer.classList.toggle('open');
    drawer.querySelectorAll('.clock-pomo-btn').forEach(b => {
      b.onclick = () => {
        const mins = Number(b.dataset.mins || 0);
        drawer.querySelectorAll('.clock-pomo-btn').forEach(x => x.classList.toggle('active', x === b && mins > 0));
        if (mins <= 0) {
          pomoEndAt = 0;
          if (pomoStatus) pomoStatus.textContent = '护眼定时：未开启';
        } else {
          pomoEndAt = Date.now() + mins * 60000;
          const api = S();
          api && api.playNote(587.33, 0.08, 'sine', 0.03);
          api && api.toast(`已开启 ${mins} 分钟观影护眼提醒`);
        }
      };
    });

    if ($('clockCocktailBtn')) $('clockCocktailBtn').onclick = () => { drawer.classList.remove('open'); openMoodCocktail(); };
    if ($('clockTicketBtn')) $('clockTicketBtn').onclick = () => { drawer.classList.remove('open'); openTicketWorkshop(); };

    const tick = () => {
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      const ss = String(now.getSeconds()).padStart(2, '0');
      if (bigTime) bigTime.textContent = `${hh}:${mm}:${ss}`;
      if (pomoEndAt > 0) {
        const left = Math.max(0, Math.ceil((pomoEndAt - Date.now()) / 1000));
        const lm = String(Math.floor(left / 60)).padStart(2, '0');
        const ls = String(left % 60).padStart(2, '0');
        if (pillText) pillText.textContent = `${hh}:${mm} · ⏳ ${lm}:${ls}`;
        if (pomoStatus) pomoStatus.textContent = `距护眼休息还有 ${lm}:${ls}`;
        if (left === 0) {
          pomoEndAt = 0;
          const api = S();
          if (api) {
            api.playNote(523.25, 0.14, 'sine', 0.045);
            api.playNote(659.25, 0.16, 'sine', 0.045, 0.12);
            api.playNote(783.99, 0.22, 'sine', 0.045, 0.24);
            api.toast('🕯 观影护眼时间到啦，起来眺望远方歇两分钟吧！');
          }
          if (pomoStatus) pomoStatus.textContent = '本次护眼计时已完成';
        }
      } else {
        if (pillText) pillText.textContent = `${hh}:${mm}`;
      }
    };
    tick();
    setInterval(tick, 1000);
  }

  // ===== 初始化绑定 =====
  function initAtelier() {
    applyTheme(activeThemeId, null, true);

    // 接管顶部 #paletteBtn，点击直接打开「十二重境 · 主题博物画廊」
    const pBtn = $('paletteBtn');
    if (pBtn) {
      const freshBtn = pBtn.cloneNode(true);
      pBtn.replaceWith(freshBtn);
      freshBtn.textContent = `主题：${getThemeMeta(activeThemeId).name.split(' · ')[0]}`;
      freshBtn.title = '打开十二重境主题博物画廊（含纸雕 / 宋韵 / 慕夏 / 鲸渊 / 影棚等 13 套主题）';
      freshBtn.onclick = openThemeAtelier;
    }

    if ($('closeThemeAtelierBtn')) $('closeThemeAtelierBtn').onclick = () => $('themeAtelierOverlay').classList.remove('open');
    if ($('themeAtelierOverlay')) $('themeAtelierOverlay').onclick = e => { if (e.target.id === 'themeAtelierOverlay') e.target.classList.remove('open'); };
    if ($('closeTicketModalBtn')) $('closeTicketModalBtn').onclick = () => $('ticketModalOverlay').classList.remove('open');
    if ($('ticketModalOverlay')) $('ticketModalOverlay').onclick = e => { if (e.target.id === 'ticketModalOverlay') e.target.classList.remove('open'); };
    if ($('closeCocktailBtn')) $('closeCocktailBtn').onclick = () => $('cocktailOverlay').classList.remove('open');
    if ($('cocktailOverlay')) $('cocktailOverlay').onclick = e => { if (e.target.id === 'cocktailOverlay') e.target.classList.remove('open'); };

    initPlayerCinemaFx();
    initCinemaClock();
    window.addEventListener('resize', () => {
      if (particlesOn) resetParticlesForTheme(getThemeMeta(activeThemeId));
    });
  }

  window.ORIKA_ATELIER = {
    openThemeAtelier,
    openTicketWorkshop,
    openMoodCocktail,
    applyTheme
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(initAtelier, 80));
  else setTimeout(initAtelier, 80);
})();

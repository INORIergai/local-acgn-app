/* ==========================================================================
   ORIKA Stage v8 · 抽片游乐场（5大真实片库实体玩具 + 随机玩法模式）
   1. 魔术发牌（3张 / 5张扇形洗牌甩牌 + 3D 翻面星火）
   2. 机甲火控（雷达扫掠 + 三段准星收束 + 锁定冲击波）
   3. 胶片老虎机（拉下实体拉杆 + 3滚轴真实海报逐列停轴）
   4. 扭蛋机（旋钮转动棘轮声 + 胶囊球滚落裂开弹出作品）
   5. 神社御神签（摇晃朱漆签筒 + 竹签沙沙声 + 抽出签文与推荐作品）
   ========================================================================== */
(function () {
  'use strict';

  const TOY_MODES = ['magic', 'mecha', 'slot', 'gacha', 'omikuji', 'dartboard', 'blindbox'];
  let selectedMode = 'random'; // random | magic | mecha | slot | gacha | omikuji | dartboard | blindbox
  let currentMode = 'magic';
  let cardCount = 3;           // 3 | 5
  let currentPool = [];
  let poolSourceNote = '';
  let activeTimers = [];
  let busy = false;

  function getApi() {
    return window.ORIKA_STAGE || null;
  }

  function clearAllTimers() {
    activeTimers.forEach(t => { clearInterval(t); clearTimeout(t); });
    activeTimers = [];
    busy = false;
  }

  function trackTimeout(fn, ms) {
    const id = setTimeout(fn, ms);
    activeTimers.push(id);
    return id;
  }

  function trackInterval(fn, ms) {
    const id = setInterval(fn, ms);
    activeTimers.push(id);
    return id;
  }

  function pickRandom(n) {
    if (!currentPool.length) return [];
    const copy = [...currentPool].sort(() => Math.random() - 0.5);
    const out = [];
    for (let i = 0; i < n; i++) out.push(copy[i % copy.length]);
    return out;
  }

  // 四级兜底抽片池：当前分类未看 -> 当前分类全部 -> 全库未看 -> 全库全部 -> 当前页面已加载列表
  async function fetchPool() {
    const api = getApi();
    if (!api) return [];
    const curType = api.getType() || 'all';
    const urls = [
      `/api/movie?type=${encodeURIComponent(curType)}&filter=unwatched&sort=recent&page=1&pageSize=160`,
      `/api/movie?type=${encodeURIComponent(curType)}&filter=all&sort=recent&page=1&pageSize=160`,
      `/api/movie?type=all&filter=unwatched&sort=recent&page=1&pageSize=160`,
      `/api/movie?type=all&filter=all&sort=recent&page=1&pageSize=160`
    ];
    for (let i = 0; i < urls.length; i++) {
      try {
        const r = await fetch(urls[i]);
        const d = await r.json();
        const list = (d && d.code === 0 && Array.isArray(d.data)) ? d.data : [];
        if (list.length >= 3 || (i === urls.length - 1 && list.length > 0)) {
          currentPool = list;
          poolSourceNote = (i >= 2 && curType !== 'all')
            ? '当前分类暂无可抽作品，已自动切换到全库为你抽取'
            : (i === 1 ? '当前分类已全部看过，已从该分类全集为你抽取' : '');
          return currentPool;
        }
      } catch (_) {}
    }
    const localItems = api.getItems() || [];
    currentPool = localItems;
    poolSourceNote = '';
    return currentPool;
  }

  function posterHtml(m, api) {
    if (api.renderPosterImg) return api.renderPosterImg(m);
    const p = api.getPosterUrl(m);
    const title = api.esc(m.title || m.fileName || '未命名');
    return p
      ? `<img src="${api.esc(p)}" alt="${title}" onerror="this.outerHTML='<div class=poster-fallback>${title}</div>'">`
      : `<div class="poster-fallback">${title}</div>`;
  }

  function renderModeTabs() {
    const api = getApi();
    const wrap = document.getElementById('playStageBody');
    if (!wrap || !api) return;

    clearAllTimers();

    if (selectedMode === 'random') {
      currentMode = TOY_MODES[Math.floor(Math.random() * TOY_MODES.length)];
    } else {
      currentMode = selectedMode;
    }

    document.querySelectorAll('.play-mode-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === selectedMode || (selectedMode === 'random' && b.dataset.mode === currentMode));
    });
    const countWrap = document.getElementById('magicCountWrap');
    if (countWrap) countWrap.style.display = currentMode === 'magic' ? 'inline-flex' : 'none';

    const noteEl = document.getElementById('playPoolNote');
    if (noteEl) {
      noteEl.textContent = poolSourceNote;
      noteEl.style.display = poolSourceNote ? 'block' : 'none';
    }

    const actionBtn = document.getElementById('repickBtn');
    if (actionBtn) {
      const labels = {
        magic: `重新洗牌发 ${cardCount} 张`,
        mecha: '重新启动火控锁定',
        slot: '再拉一次拉杆',
        gacha: '再扭一颗扭蛋',
        omikuji: '再摇一次签筒',
        dartboard: '重新投掷飞镖',
        blindbox: '换三袋新盲盒'
      };
      actionBtn.textContent = selectedMode === 'random' ? '随机换一台再玩' : (labels[currentMode] || '再来一次');
    }

    if (currentMode === 'magic') renderMagicianFan();
    else if (currentMode === 'mecha') renderMechaLock();
    else if (currentMode === 'slot') renderSlotMachine();
    else if (currentMode === 'gacha') renderGachapon();
    else if (currentMode === 'omikuji') renderOmikuji();
    else if (currentMode === 'dartboard') renderDartboard();
    else renderBlindbox();
  }

  // ===== 玩法 1：魔术师扇形发牌（3 张 / 5 张） =====
  function renderMagicianFan() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    const picks = pickRandom(cardCount);
    if (!picks.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品，先去扫描入库吧</div>';
      return;
    }

    const total = picks.length;
    const mid = (total - 1) / 2;

    body.innerHTML = `
      <div class="magic-fan count-${total}" id="magicFan">
        ${picks.map((m, i) => {
          const offset = i - mid;
          const angle = offset * (total === 5 ? 9.5 : 12);
          const liftY = Math.abs(offset) * Math.abs(offset) * (total === 5 ? 7 : 10);
          const spreadX = offset * (total === 5 ? 118 : 168);
          return `
            <div class="magic-card dealing"
                 data-i="${i}"
                 style="--tx:${spreadX}px; --ty:${liftY}px; --rot:${angle}deg; z-index:${10 + i};">
              <div class="flip-face flip-back magic-back">
                <div class="magic-frame-line"></div>
                <div style="font-size:22px;opacity:0.85;">0${i + 1}</div>
                <div style="font-size:12px;opacity:0.65;">点击翻牌</div>
              </div>
              <div class="flip-face flip-front">
                <div class="flip-front-art">${posterHtml(m, api)}</div>
                <div class="flip-front-foot">
                  <strong>${api.esc(m.title || m.fileName)}</strong>
                  <button class="btn-play" style="height:32px;font-size:12px;width:100%;justify-content:center" data-pick="${i}">送上主舞台</button>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    const cards = [...body.querySelectorAll('.magic-card')];
    cards.forEach((card, i) => {
      trackTimeout(() => {
        card.classList.remove('dealing');
        api.playNote(420 + i * 62, 0.055, 'triangle', 0.032);
      }, 90 + i * 75);

      card.onclick = e => {
        const pickAttr = e.target.getAttribute('data-pick');
        if (pickAttr !== null) {
          api.focusMovieFromToy(picks[Number(pickAttr)]);
          return;
        }
        if (!card.classList.contains('flipped')) {
          card.classList.add('flipped');
          card.style.zIndex = 50;
          const r = card.getBoundingClientRect();
          api.spawnBurst(r.left + r.width / 2, r.top + r.height / 2, 22, ['#e5c690', '#fff4d6', '#d89b6a'], 5.2);
          api.playNote(659.25, 0.14, 'triangle', 0.05);
          api.playNote(880, 0.18, 'sine', 0.04, 0.06);
        }
      };
    });
  }

  // ===== 玩法 2：机甲火控雷达锁定 =====
  function renderMechaLock() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    if (!currentPool.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品</div>';
      return;
    }

    body.innerHTML = `
      <div class="mecha-hud" id="mechaHud">
        <div class="mecha-radar">
          <div class="radar-ring r1"></div>
          <div class="radar-ring r2"></div>
          <div class="radar-sweep"></div>
          <div class="mecha-bracket tl"></div>
          <div class="mecha-bracket tr"></div>
          <div class="mecha-bracket bl"></div>
          <div class="mecha-bracket br"></div>
          <div class="mecha-target-card" id="mechaTargetCard">
            <div class="poster-fallback">目标扫描中…</div>
          </div>
        </div>
        <div class="mecha-readout">
          <div class="mecha-status" id="mechaStatus">SCANNING // 正在检索片库目标</div>
          <div class="mecha-name" id="mechaName">---</div>
          <div class="mecha-actions" id="mechaActions" style="opacity:0;pointer-events:none;transition:opacity 0.28s ease;">
            <button class="btn-play" id="mechaGoBtn" style="height:40px;font-size:13px;">出击 · 送上主舞台</button>
            <button class="btn-soft" id="mechaPlayNowBtn" style="height:40px;font-size:13px;">直接开播</button>
          </div>
        </div>
      </div>
    `;

    const hud = document.getElementById('mechaHud');
    const cardBox = document.getElementById('mechaTargetCard');
    const statusEl = document.getElementById('mechaStatus');
    const nameEl = document.getElementById('mechaName');
    const actEl = document.getElementById('mechaActions');

    let step = 0;
    const totalSteps = 16;
    const finalTarget = pickRandom(1)[0];

    const timer = trackInterval(() => {
      step++;
      const m = step < totalSteps ? pickRandom(1)[0] : finalTarget;
      cardBox.innerHTML = posterHtml(m, api);
      nameEl.textContent = m.title || m.fileName;

      if (step < 10) {
        api.playNote(280 + step * 18, 0.035, 'square', 0.02);
        statusEl.textContent = `SCANNING // 候选目标 #${String(m.id).padStart(4, '0')}`;
      } else if (step < totalSteps) {
        hud.classList.add('acquiring');
        api.playNote(520 + (step - 10) * 45, 0.045, 'sawtooth', 0.024);
        statusEl.textContent = 'ACQUIRING // 准星收束中…';
      } else {
        clearInterval(timer);
        hud.classList.remove('acquiring');
        hud.classList.add('locked');
        statusEl.textContent = 'TARGET LOCKED // 已锁定今晚主角';
        actEl.style.opacity = '1';
        actEl.style.pointerEvents = 'auto';

        const r = cardBox.getBoundingClientRect();
        api.spawnBurst(r.left + r.width / 2, r.top + r.height / 2, 32, ['#e5c690', '#fff4d6', '#e06d78'], 6.4);
        api.playNote(587.33, 0.12, 'triangle', 0.055);
        api.playNote(880, 0.26, 'triangle', 0.06, 0.08);

        document.getElementById('mechaGoBtn').onclick = () => api.focusMovieFromToy(finalTarget);
        document.getElementById('mechaPlayNowBtn').onclick = () => api.focusMovieFromToy(finalTarget, true);
      }
    }, 90);
  }

  // ===== 玩法 3：胶片老虎机（3滚轴 + 实体机械拉杆） =====
  function renderSlotMachine() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    if (!currentPool.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品</div>';
      return;
    }

    body.innerHTML = `
      <div class="slot-wrap">
        <div class="slot-machine">
          <div class="slot-marquee" id="slotMarquee">ORIKA 35MM · 拉下拉杆开奖</div>
          <div class="slot-reels">
            <div class="slot-reel" id="slotReel0"><div class="poster-fallback">?</div></div>
            <div class="slot-reel center-reel" id="slotReel1"><div class="poster-fallback">?</div></div>
            <div class="slot-reel" id="slotReel2"><div class="poster-fallback">?</div></div>
          </div>
          <div class="slot-foot" id="slotFoot">点任意一轴送上主舞台，或拉右侧拉杆重摇</div>
        </div>
        <button class="slot-lever" id="slotLever" title="拉下拉杆">
          <span class="lever-shaft"></span>
          <span class="lever-knob"></span>
        </button>
      </div>
    `;

    const lever = document.getElementById('slotLever');
    lever.onclick = spinSlot;
    trackTimeout(spinSlot, 120);
  }

  function spinSlot() {
    if (busy) return;
    const api = getApi();
    const lever = document.getElementById('slotLever');
    const marquee = document.getElementById('slotMarquee');
    const foot = document.getElementById('slotFoot');
    if (!lever || !api) return;
    busy = true;

    lever.classList.remove('pulled');
    void lever.offsetWidth;
    lever.classList.add('pulled');
    api.playNote(220, 0.08, 'sawtooth', 0.04);
    api.playNote(160, 0.1, 'triangle', 0.04, 0.06);
    marquee.textContent = 'SPINNING // 胶片滚轴高速旋转中…';
    foot.textContent = '等待三列逐一落定…';

    const winners = pickRandom(3);
    const stopSteps = [12, 18, 24];
    const reels = [0, 1, 2].map(i => document.getElementById(`slotReel${i}`));
    reels.forEach(r => r.classList.remove('settled'));

    let tick = 0;
    const t = trackInterval(() => {
      tick++;
      api.playNote(320 + (tick % 6) * 45, 0.03, 'triangle', 0.022);

      reels.forEach((reel, idx) => {
        if (tick < stopSteps[idx]) {
          const randM = pickRandom(1)[0];
          reel.innerHTML = posterHtml(randM, api);
        } else if (tick === stopSteps[idx]) {
          const w = winners[idx];
          reel.innerHTML = `
            ${posterHtml(w, api)}
            <div class="slot-caption">${api.esc(w.title || w.fileName)}</div>
          `;
          reel.classList.add('settled');
          reel.onclick = () => api.focusMovieFromToy(w);
          const rect = reel.getBoundingClientRect();
          api.spawnBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 18, ['#e5c690', '#fff4d6'], 4.8);
          api.playNote(523.25 + idx * 130, 0.14, 'triangle', 0.055);
        }
      });

      if (tick >= stopSteps[2]) {
        clearInterval(t);
        busy = false;
        marquee.textContent = 'JACKPOT // 三部今晚候选已就位，点任意一部开演！';
        foot.innerHTML = `
          <button class="btn-play" id="slotPlayCenter" style="height:36px;font-size:12px;">直接开播中间主角</button>
        `;
        document.getElementById('slotPlayCenter').onclick = () => api.focusMovieFromToy(winners[1], true);
      }
    }, 75);
  }

  // ===== 玩法 4：ACGN 扭蛋机（旋钮转动 + 胶囊滚落裂开） =====
  function renderGachapon() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    if (!currentPool.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品</div>';
      return;
    }

    const ballColors = ['#d89b6a', '#8fa8c8', '#c87f8a', '#9eb89c', '#e5c690', '#a995bf', '#7fa8a8', '#d4a373'];
    body.innerHTML = `
      <div class="gacha-stage">
        <div class="gacha-machine" id="gachaMachine">
          <div class="gacha-dome">
            ${ballColors.map((c, i) => `<span class="gacha-ball" style="--bc:${c};--bx:${(i % 4) * 34 + 14}px;--by:${Math.floor(i / 4) * 32 + 48}px;--bd:${i * 0.08}s;"></span>`).join('')}
          </div>
          <div class="gacha-base">
            <button class="gacha-knob" id="gachaKnob" title="点击扭动旋钮">
              <span class="knob-bar"></span>
            </button>
            <div class="gacha-chute" id="gachaChute">
              <div class="dropped-capsule" id="droppedCapsule">
                <span class="cap-top"></span>
                <span class="cap-bot"></span>
              </div>
            </div>
          </div>
        </div>
        <div class="gacha-reveal" id="gachaReveal">
          <div style="color:var(--muted);font-size:14px;">点一下左侧金属旋钮，扭出一颗今晚的神秘扭蛋</div>
        </div>
      </div>
    `;

    document.getElementById('gachaKnob').onclick = twistGacha;
    trackTimeout(twistGacha, 160);
  }

  function twistGacha() {
    if (busy) return;
    const api = getApi();
    const machine = document.getElementById('gachaMachine');
    const knob = document.getElementById('gachaKnob');
    const cap = document.getElementById('droppedCapsule');
    const reveal = document.getElementById('gachaReveal');
    if (!machine || !api) return;
    busy = true;

    const winner = pickRandom(1)[0];
    machine.classList.remove('shaking');
    knob.classList.remove('twisting');
    cap.classList.remove('dropped', 'cracked');
    void machine.offsetWidth;

    machine.classList.add('shaking');
    knob.classList.add('twisting');
    reveal.innerHTML = '<div style="color:var(--accent);font-size:14px;">咔哒咔哒… 胶囊正在滚落滑道！</div>';

    // 棘轮咔哒声
    [0, 110, 220, 340].forEach((ms, i) => {
      trackTimeout(() => api.playNote(260 + i * 55, 0.04, 'square', 0.03), ms);
    });

    trackTimeout(() => {
      cap.classList.add('dropped');
      api.playNote(180, 0.08, 'triangle', 0.05);
    }, 460);

    trackTimeout(() => {
      cap.classList.add('cracked');
      const r = cap.getBoundingClientRect();
      api.spawnBurst(r.left + r.width / 2, r.top + r.height / 2, 34, ['#e5c690', '#fff4d6', '#e08996', '#9cd4a5'], 6.2);
      api.playNote(659.25, 0.14, 'triangle', 0.055);
      api.playNote(987.77, 0.24, 'sine', 0.05, 0.08);

      reveal.innerHTML = `
        <div class="gacha-prize-card">
          <div class="gacha-prize-art">${posterHtml(winner, api)}</div>
          <div class="gacha-prize-info">
            <span class="eyebrow-pill" style="margin-bottom:6px;">SSR · 扭蛋开出</span>
            <strong>${api.esc(winner.title || winner.fileName)}</strong>
            <div style="display:flex;gap:8px;margin-top:12px;">
              <button class="btn-play" id="gachaStageBtn" style="height:36px;font-size:12px;">送上主舞台</button>
              <button class="btn-soft" id="gachaPlayBtn" style="height:36px;font-size:12px;">直接开播</button>
            </div>
          </div>
        </div>
      `;
      document.getElementById('gachaStageBtn').onclick = () => api.focusMovieFromToy(winner);
      document.getElementById('gachaPlayBtn').onclick = () => api.focusMovieFromToy(winner, true);
      busy = false;
    }, 900);
  }

  // ===== 玩法 5：神社御神签（摇晃木签筒 + 竹签甩出 + 签文展开） =====
  const FORTUNES = [
    { rank: '大吉', line: '今夜宜关灯全屏，一集入魂停不下来' },
    { rank: '神作签', line: '缘分已到，这部藏在角落的宝藏正在等你' },
    { rank: '中吉', line: '配上一杯冰饮，刚好放松一整晚' },
    { rank: '夜猫签', line: '看完这一部再睡，明天绝不后悔' },
    { rank: '小吉', line: '轻轻松松看一集，烦恼退散' }
  ];

  function renderOmikuji() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    if (!currentPool.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品</div>';
      return;
    }

    body.innerHTML = `
      <div class="omikuji-stage">
        <div class="shrine-box-wrap" id="shrineBoxWrap" title="点击摇晃签筒">
          <div class="bamboo-stick" id="bambooStick">第 07 签</div>
          <div class="shrine-box" id="shrineBox">
            <div class="shrine-label">御神籤</div>
          </div>
        </div>
        <div class="omikuji-paper" id="omikujiPaper">
          <div style="color:var(--muted);font-size:14px;">点一下左侧朱漆签筒，摇出一支今晚的片单签</div>
        </div>
      </div>
    `;

    document.getElementById('shrineBoxWrap').onclick = shakeOmikuji;
    trackTimeout(shakeOmikuji, 150);
  }

  function shakeOmikuji() {
    if (busy) return;
    const api = getApi();
    const box = document.getElementById('shrineBox');
    const stick = document.getElementById('bambooStick');
    const paper = document.getElementById('omikujiPaper');
    if (!box || !api) return;
    busy = true;

    const winner = pickRandom(1)[0];
    const fortune = FORTUNES[Math.floor(Math.random() * FORTUNES.length)];
    const num = String(Math.floor(Math.random() * 99) + 1).padStart(2, '0');

    box.classList.remove('shaking');
    stick.classList.remove('ejected');
    paper.classList.remove('unfolded');
    void box.offsetWidth;

    box.classList.add('shaking');
    stick.textContent = `第 ${num} 签`;
    paper.innerHTML = '<div style="color:var(--accent);font-size:14px;">沙沙沙… 正在为你摇签…</div>';

    // 竹签碰撞声
    [0, 120, 240, 360, 480].forEach((ms, i) => {
      trackTimeout(() => api.playNote(680 + (i % 3) * 140, 0.035, 'triangle', 0.028), ms);
    });

    trackTimeout(() => {
      stick.classList.add('ejected');
      api.playNote(920, 0.12, 'sine', 0.045);
    }, 560);

    trackTimeout(() => {
      const r = stick.getBoundingClientRect();
      api.spawnBurst(r.left + r.width / 2, r.top + 20, 26, ['#e5c690', '#e07b67', '#fff4d6'], 5.2);
      api.playNote(587.33, 0.15, 'triangle', 0.05);
      api.playNote(880, 0.25, 'sine', 0.045, 0.08);

      paper.classList.add('unfolded');
      paper.innerHTML = `
        <div class="omikuji-card">
          <div class="omikuji-rank">${fortune.rank}</div>
          <div class="omikuji-art">${posterHtml(winner, api)}</div>
          <div class="omikuji-body">
            <div class="omikuji-quote">「${fortune.line}」</div>
            <strong class="omikuji-title">${api.esc(winner.title || winner.fileName)}</strong>
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button class="btn-play" id="omiStageBtn" style="height:36px;font-size:12px;">收下此签</button>
              <button class="btn-soft" id="omiPlayBtn" style="height:36px;font-size:12px;">直接开播</button>
            </div>
          </div>
        </div>
      `;
      document.getElementById('omiStageBtn').onclick = () => api.focusMovieFromToy(winner);
      document.getElementById('omiPlayBtn').onclick = () => api.focusMovieFromToy(winner, true);
      busy = false;
    }, 900);
  }

  // ===== 玩法 6：飞镖旋转黑胶盘（投掷飞镖定格靶心，抽出命中主角） =====
  let dartItems = [];
  function renderDartboard() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    dartItems = pickRandom(6);
    if (!dartItems.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品</div>';
      return;
    }
    body.innerHTML = `
      <div class="dart-arena">
        <div class="dart-wheel-wrap" id="dartWheelWrap" title="点击投掷飞镖！">
          <div class="dart-wheel spinning" id="dartWheel">
            ${dartItems.map((m, i) => `
              <div class="dart-slice" style="--a:${i * 60}deg">
                <div class="dart-slice-thumb">${posterHtml(m, api)}</div>
              </div>
            `).join('')}
            <div class="dart-bullseye">🎯</div>
          </div>
          <div class="dart-pin" id="dartPin">➤</div>
        </div>
        <div class="dart-result" id="dartResult">
          <div class="dart-hint">点击旋转靶盘任意位置，甩出飞镖钉住今晚的主角</div>
          <button class="btn-play" id="throwDartBtn" style="height:38px;font-size:13px;padding:0 22px;">🎯 投掷飞镖</button>
        </div>
      </div>
    `;
    const go = () => throwDart();
    document.getElementById('dartWheelWrap').onclick = go;
    document.getElementById('throwDartBtn').onclick = go;
  }

  function throwDart() {
    const api = getApi();
    if (busy || !dartItems.length) return;
    busy = true;
    const wheel = document.getElementById('dartWheel');
    const pin = document.getElementById('dartPin');
    const res = document.getElementById('dartResult');
    const winIdx = Math.floor(Math.random() * dartItems.length);
    const winner = dartItems[winIdx];
    const stopAngle = 720 + (360 - winIdx * 60);

    api.playNote(440, 0.06, 'sine', 0.03);
    if (pin) { pin.classList.remove('stuck'); void pin.offsetWidth; pin.classList.add('flying'); }
    if (wheel) {
      wheel.classList.remove('spinning');
      wheel.style.transition = 'transform 0.9s cubic-bezier(0.16, 1, 0.3, 1)';
      wheel.style.transform = `rotate(${stopAngle}deg)`;
    }
    trackTimeout(() => {
      if (pin) { pin.classList.remove('flying'); pin.classList.add('stuck'); }
      api.playNote(180, 0.12, 'triangle', 0.07);
      api.playNote(783.99, 0.2, 'sine', 0.045, 0.06);
      const r = wheel ? wheel.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
      api.spawnBurst(r.left + r.width / 2, r.top + 36, 26, ['#e5c690', '#e07b67', '#fff4d6'], 5.2);
      res.innerHTML = `
        <div class="omikuji-card">
          <div class="omikuji-art">${posterHtml(winner, api)}</div>
          <div class="omikuji-body">
            <div class="omikuji-quote">🎯 正中靶心 · 命中作品</div>
            <strong class="omikuji-title">${api.esc(winner.title || winner.fileName)}</strong>
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button class="btn-play" id="dartStageBtn" style="height:36px;font-size:12px;">送上主舞台</button>
              <button class="btn-soft" id="dartPlayBtn" style="height:36px;font-size:12px;">直接开播</button>
            </div>
          </div>
        </div>
      `;
      document.getElementById('dartStageBtn').onclick = () => api.focusMovieFromToy(winner);
      document.getElementById('dartPlayBtn').onclick = () => api.focusMovieFromToy(winner, true);
      busy = false;
    }, 920);
  }

  // ===== 玩法 7：胶片盲盒撕袋（3袋密封哑光铝箔袋，点击撕开锯齿封口弹出主角） =====
  function renderBlindbox() {
    const api = getApi();
    const body = document.getElementById('playStageBody');
    const picks = pickRandom(3);
    if (!picks.length) {
      body.innerHTML = '<div style="padding:48px 0;color:var(--muted);">片库里还没有作品</div>';
      return;
    }
    const editions = ['EDITION 01 · 典藏胶片', 'EDITION 02 · 午夜限定', 'EDITION 03 · 导演剪辑'];
    body.innerHTML = `
      <div class="blindbox-stage">
        <div class="blindbox-row" id="blindboxRow">
          ${picks.map((m, i) => `
            <div class="foil-bag" data-bi="${i}">
              <div class="foil-tear-strip"><span>✂ 点击沿虚线撕开封口</span></div>
              <div class="foil-pouch">
                <div class="foil-seal-badge">ORIKA<br><small>${editions[i % 3]}</small></div>
                <div class="foil-reveal-card">
                  <div class="foil-reveal-poster">${posterHtml(m, api)}</div>
                  <div class="foil-reveal-title">${api.esc(m.title || m.fileName)}</div>
                  <div class="foil-reveal-acts">
                    <button class="btn-play foil-stage-btn" data-bi="${i}" style="height:32px;font-size:11px;padding:0 12px;">进舞台</button>
                    <button class="btn-soft foil-play-btn" data-bi="${i}" style="height:32px;font-size:11px;padding:0 10px;">开播</button>
                  </div>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    body.querySelectorAll('.foil-bag').forEach((bag, idx) => {
      bag.onclick = e => {
        if (e.target.closest('.foil-stage-btn')) { e.stopPropagation(); api.focusMovieFromToy(picks[idx]); return; }
        if (e.target.closest('.foil-play-btn')) { e.stopPropagation(); api.focusMovieFromToy(picks[idx], true); return; }
        if (bag.classList.contains('ripped')) return;
        bag.classList.add('ripping');
        [0, 70, 140, 210].forEach((ms, k) => trackTimeout(() => api.playNote(520 + k * 90, 0.04, 'sawtooth', 0.025), ms));
        trackTimeout(() => {
          bag.classList.remove('ripping');
          bag.classList.add('ripped');
          const r = bag.getBoundingClientRect();
          api.spawnBurst(r.left + r.width / 2, r.top + 36, 22, ['#e5c690', '#fff4d6', '#9bb0d4'], 4.8);
          api.playNote(659.25, 0.14, 'triangle', 0.05);
          api.playNote(880, 0.22, 'sine', 0.04, 0.08);
        }, 280);
      };
    });
  }

  // ===== 外部入口绑定 =====
  window.ORIKA_PLAY = {
    async open() {
      const overlay = document.getElementById('pickOverlay');
      if (!overlay) return;
      overlay.classList.add('open');
      document.getElementById('playStageBody').innerHTML =
        '<div style="padding:48px 0;color:var(--muted);">正在准备片库…</div>';
      await fetchPool();
      renderModeTabs();
    },
    close() {
      clearAllTimers();
      const overlay = document.getElementById('pickOverlay');
      if (overlay) overlay.classList.remove('open');
    },
    initControls() {
      document.querySelectorAll('.play-mode-btn').forEach(btn => {
        btn.onclick = () => {
          selectedMode = btn.dataset.mode;
          renderModeTabs();
        };
      });
      document.querySelectorAll('.count-btn').forEach(btn => {
        btn.onclick = () => {
          cardCount = Number(btn.dataset.count) || 3;
          document.querySelectorAll('.count-btn').forEach(b => b.classList.toggle('active', b === btn));
          if (currentMode === 'magic') renderModeTabs();
        };
      });
      const repick = document.getElementById('repickBtn');
      if (repick) {
        repick.onclick = () => {
          if (selectedMode === 'random') { renderModeTabs(); return; }
          if (currentMode === 'slot') spinSlot();
          else if (currentMode === 'gacha') twistGacha();
          else if (currentMode === 'omikuji') shakeOmikuji();
          else if (currentMode === 'dartboard') renderDartboard();
          else renderModeTabs();
        };
      }
      const closeBtn = document.getElementById('closePickBtn');
      if (closeBtn) closeBtn.onclick = () => window.ORIKA_PLAY.close();
    }
  };
})();

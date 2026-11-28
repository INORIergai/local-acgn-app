/* ============================================================
   insights-v2.js · 四大功能页改版（2026-11-28）
   ------------------------------------------------------------
   覆盖：新作监视 / 年度报告 / 刮削失败 / 海报健康
   范围：每页两个 scope ——
     'all'   一般向版（口径：排除 AV/里番之外的全库）
     'adult' 隐私版（隐私内容组，随锁隐藏，仅 AV/里番口径）
   设计目标：像「年度观影报告」一样的展示性页面。
   纪律：
     · 图标一律 SVG 线性绘制（不用 emoji 做图标）
     · 单一物理曲线 cubic-bezier(0.33,1,0.68,1)；入场错峰一次；数字一次性 count-up
     · 颜色全部走语义令牌（--primary / --ok / --warn / --danger / --text-muted）
     · 零动态代码执行：卡片动作全部 data-* 属性 + 显式分发（无 eval/Function）
   ============================================================ */
(function () {
  'use strict';

  /* ---------- 公共工具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function posterUrl(m) {
    var fn = window.getPosterUrl;
    if (typeof fn === 'function') { try { return fn(m) || ''; } catch (e) { /* 本地兜底 */ } }
    var p = m.posterPath || '';
    var local = m.localPosterPath ? String(m.localPosterPath).split(/[\\/]/).pop() : '';
    if (/^https?:\/\//i.test(p || '')) {
      if (local) p = local;
      else return '/api/movie/poster/proxy?url=' + encodeURIComponent(p);
    }
    if (!p && local) p = local;
    if (!p) return '';
    return '/api/movie/poster/' + p;
  }
  function svg(name, size, sw) {
    var d = {
      bell: 'M6 16 v-5 a6 6 0 0 1 12 0 v5 l2 3 H4 z M10 21 a2.5 2.5 0 0 0 4 0',
      chart: 'M4 20 V4 M4 20 h16 M8 20 v-7 M12 20 v-11 M16 20 v-5 M20 20 v-9',
      alert: 'M12 3 L22 20 H2 z M12 9 v5 M12 17 h.01',
      image: 'M4 5 h16 v14 h-16 z M4 15 l5 -5 l4 4 l3 -3 l4 4 M9.5 8.5 a1.5 1.5 0 1 0 0 3 a1.5 1.5 0 1 0 0 -3',
      refresh: 'M20 12 a8 8 0 1 1 -2.3 -5.7 M18 2 v5 h-5',
      check: 'M4 12 l5 5 L20 6',
      wrench: 'M14 5 a4.5 4.5 0 0 0 -6 6 L3 16 l3 3 l5 -5 a4.5 4.5 0 0 0 6 -6 l-2.5 2.5 l-2 -2 z',
      lock: 'M6 11 h12 v9 h-12 z M9 11 V8 a3 3 0 0 1 6 0 v3',
      play: 'M8 5 L19 12 L8 19 Z',
      user: 'M12 4 a4 4 0 1 0 0 8 a4 4 0 1 0 0 -8 M4 20 a8 8 0 0 1 16 0',
      arrow: 'M7 17 L17 7 M9 7 h8 v8'
    }[name] || '';
    return '<svg width="' + (size || 16) + '" height="' + (size || 16) + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="' + (sw || 1.8) + '" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="' + d + '"></path></svg>';
  }
  function countUp(el, target, suffix) {
    if (!el) return;
    var t0 = null, DUR = 800;
    function step(ts) {
      if (!t0) t0 = ts;
      var p = Math.min(1, (ts - t0) / DUR);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * eased) + (suffix || '');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }
  function getFeatureView() {
    var fv = document.getElementById('featureView');
    if (fv) { fv.style.display = 'block'; }
    return fv;
  }
  function setSidebarCount(id, n) {
    var el = document.getElementById(id);
    if (el) el.textContent = String(n);
  }
  function scopeBadge(scope) {
    return scope === 'adult'
      ? '<span class="ins2-scope-badge">' + svg('lock', 12) + '隐私版 · 仅 AV/里番</span>'
      : '';
  }

  var view = null;   // 当前实例（切页时丢弃）

  function destroy() {
    if (view && view.el && view.el.parentNode) view.el.parentNode.removeChild(view.el);
    view = null;
    // 2026-11-28 实机验收修正：featureView 里可能残留其他功能页模块的根节点
    // （如 privacy-history 的 .icv-hist 只在自身进入时清空），切进本模块前统一清场，
    // 避免新旧两页内容叠加显示。
    var fv = document.getElementById('featureView');
    if (fv) {
      while (fv.firstChild) fv.removeChild(fv.firstChild);
    }
  }

  /* ============================================================
     ① 新作监视（scope: all | adult）
     ============================================================ */
  function renderNewReleases(scope) {
    destroy();
    var o = {
      scope: scope, days: 30, kind: scope === 'adult' ? 'jav' : 'all', adult: scope === 'adult',
      actress: null, loading: true, timeline: null, actresses: []
    };
    var root = document.createElement('div');
    root.className = 'ins2 ins2-nr';
    getFeatureView().appendChild(root);
    view = { el: root };

    var KINDS_ALL = [['all', '全部'], ['jav', 'AV'], ['anime', '里番'], ['film', '影视'], ['cartoon', '动漫'], ['comic', '漫画'], ['novel', '轻小说']];
    var KINDS_ADULT = [['jav', 'AV'], ['anime', '里番']];

    function load() {
      o.loading = true;
      render();
      var kindParam = o.kind;
      Promise.all([
        fetch('/api/new-release/timeline?kind=' + encodeURIComponent(kindParam) + '&days=' + o.days + '&limit=800'
          + (o.adult ? '' : '&excludeAdult=1')).then(function (r) { return r.json(); }),
        fetch('/api/new-release/actresses?days=' + o.days).then(function (r) { return r.json(); })
      ]).then(function (rs) {
        o.timeline = (rs[0] && rs[0].data) || {};
        o.actresses = (rs[1] && rs[1].code === 0 && rs[1].data) || [];
        o.loading = false;
        render();
      }).catch(function () { o.loading = false; render(); });
    }

    /** 属性驱动卡片：url / movieId / 动作全部 data-*，事件里显式分发（零动态执行） */
    function nrCard(n, idx) {
      var tag = n.kind === 'comic' ? '漫画' : n.kind === 'novel' ? '轻小说' : (n.kind === 'anime' ? '里番' : 'AV');
      var clickAttrs = n.url
        ? ' data-url="' + esc(n.url) + '"'
        : (n.movieId ? ' data-mid="' + n.movieId + '"' : '');
      return '<div class="ins2-nr-card" style="--i:' + idx + '"' + clickAttrs + ' role="button" tabindex="0">' +
        '<span class="ins2-nr-cover"><img src="/api/new-release/cover/' + n.id + '" alt="" loading="lazy" decoding="async" ' +
        'onerror="this.classList.add(\'is-fail\')" draggable="false">' +
        '<b class="ins2-nr-tag">' + tag + '</b></span>' +
        '<span class="ins2-nr-meta">' +
          '<b title="' + esc(n.title || '') + '">' + esc(n.title || n.avid || '未命名') + '</b>' +
          (n.avid ? '<i>' + esc(n.avid) + '</i>' : '') +
          (n.actress && n.actress !== n.title ? '<em>' + esc(n.actress) + '</em>' : '') +
          '<span class="ins2-nr-acts">' +
            (n.url ? '<button data-act="open">' + svg('arrow', 11) + ' 查看详情</button>' : '') +
            (n.actress && (!n.kind || n.kind === 'jav')
              ? '<button data-act="only-her" data-name="' + esc(n.actress) + '" data-aid="' + (n.actressId || '') + '">只看她</button>' : '') +
            '<button data-act="read">' + (n.read === 0 ? '标为已读' : '已读') + '</button>' +
            '<button class="is-danger" data-act="del">删除</button>' +
          '</span>' +
        '</span>' +
      '</div>';
    }

    function render() {
      var tl = o.timeline;
      var total = tl ? (tl.total || 0) : 0;
      var actressCount = o.actresses.length;

      var head =
        '<div class="ins2-hero">' +
          '<span class="ins2-emblem">' + svg('bell', 26) + '</span>' +
          '<div class="ins2-hero-txt">' +
            '<h2>' + (o.adult ? '新作监视 · 隐私' : '新作监视') + '</h2>' +
            '<p>' + (o.adult ? 'AV / 里番新作雷达 · ' : '全源新作雷达 · ') + '近 ' + o.days + ' 天 · 共 <b>' + total + '</b> 部' +
              (actressCount ? ' · ' + actressCount + ' 位女优有新作' : '') + '</p>' +
          '</div>' +
          scopeBadge(o.scope) +
          '<div class="ins2-hero-acts">' +
            '<button class="ins2-act" id="ins2NrCheck">' + svg('refresh', 14) + ' 立即检查</button>' +
          '</div>' +
        '</div>';

      var daysBar = '<div class="ins2-days">' +
        [7, 30, 90].map(function (n) {
          return '<button class="ins2-days-btn' + (o.days === n ? ' is-on' : '') + '" data-days="' + n + '">近 ' + n + ' 天</button>';
        }).join('') + '</div>';

      var tabs = '<div class="ins2-tabs">' + (o.adult ? KINDS_ADULT : KINDS_ALL).map(function (k) {
        return '<button class="ins2-tab' + (o.kind === k[0] ? ' is-on' : '') + '" data-kind="' + k[0] + '">' + k[1] + '</button>';
      }).join('') + '</div>';

      var chips = '';
      if (o.actresses.length) {
        chips = '<div class="ins2-chipwrap"><div class="ins2-chiprow">' + o.actresses.slice(0, 24).map(function (c, i) {
          return '<button class="ins2-chip' + (o.actress === c.name ? ' is-on' : '') + '" data-actress="' + esc(c.name) + '" style="--i:' + i + '">' +
            '<span class="ins2-chip-av">' + esc((c.name || '?').slice(0, 1)) + '</span>' + esc(c.name) + '<b>' + c.count + '</b></button>';
        }).join('') + '</div></div>';
      }

      var body = '';
      if (o.loading) {
        body = '<div class="ins2-empty is-loading">' + svg('refresh', 22) + '<b>正在拉取新作雷达…</b></div>';
      } else if (!tl || !tl.groups || !tl.groups.length) {
        /* 里番新作没有独立数据源（监控器只覆盖 AV 女优 / kmoe 漫画 / 轻小说），
         * 这里给明确说明，而不是让用户以为是「没新作」或点了没反应。 */
        body = o.adult && o.kind === 'anime'
          ? '<div class="ins2-empty">' + svg('bell', 26) + '<b>里番新作暂无数据源</b><span>新作监视目前覆盖 AV 女优与漫画 / 轻小说；里番请用「里番库 → 未观看」查看入库</span></div>'
          : '<div class="ins2-empty">' + svg('bell', 26) + '<b>暂无新作</b><span>点「立即检查」扫描一轮全源新作</span></div>';
      } else {
        var filtered = tl.groups.map(function (g) {
          return { date: g.date, items: g.items.filter(function (n) { return !o.actress || n.actress === o.actress; }) };
        }).filter(function (g) { return g.items.length; });
        body = '<div class="ins2-rail">' + filtered.map(function (g) {
          return '<div class="ins2-rail-day">' +
            '<div class="ins2-rail-node"><i></i><b>' + esc(g.date.slice(5).replace('-', ' / ')) + '</b><span>' + g.items.length + '</span></div>' +
            '<div class="ins2-rail-row">' + g.items.map(nrCard).join('') + '</div>' +
          '</div>';
        }).join('') + '</div>';
      }

      root.innerHTML = head + daysBar + tabs + chips + body;

      root.querySelector('#ins2NrCheck').addEventListener('click', function () {
        if (typeof window.triggerNewReleaseCheck === 'function') window.triggerNewReleaseCheck(o.adult ? 'all' : 'all');
      });
      root.querySelectorAll('[data-days]').forEach(function (b) {
        b.addEventListener('click', function () { o.days = parseInt(b.dataset.days, 10); load(); });
      });
      root.querySelectorAll('[data-kind]').forEach(function (b) {
        b.addEventListener('click', function () { o.kind = b.dataset.kind; o.actress = null; load(); });
      });
      root.querySelectorAll('[data-actress]').forEach(function (b) {
        b.addEventListener('click', function () {
          o.actress = (o.actress === b.dataset.actress) ? null : b.dataset.actress;
          render();
        });
      });
      root.querySelectorAll('.ins2-nr-card').forEach(function (card) {
        card.addEventListener('click', function (ev) {
          if (ev.target.closest('button')) return;   // 动作按钮自己处理
          if (card.dataset.url) {
            try { window.open(card.dataset.url, '_blank'); } catch (e) { /* 忽略 */ }
          } else if (card.dataset.mid && typeof window.showMovieDetail === 'function') {
            window.showMovieDetail(parseInt(card.dataset.mid, 10));
          }
        });
      });
      root.querySelectorAll('[data-act]').forEach(function (b) {
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var card = b.closest('.ins2-nr-card');
          var act = b.dataset.act;
          if (act === 'open' && card && card.dataset.url) {
            try { window.open(card.dataset.url, '_blank'); } catch (e) { /* 忽略 */ }
          } else if (act === 'only-her' && typeof window.filterByActressName === 'function') {
            window.filterByActressName(b.dataset.name, b.dataset.aid ? parseInt(b.dataset.aid, 10) : null);
          } else if (act === 'read') {
            if (typeof window.markNotificationRead === 'function') window.markNotificationRead(nrIdOf(card));
            b.textContent = '已读';
          } else if (act === 'del') {
            if (typeof window.deleteNewReleaseNotification === 'function') {
              window.deleteNewReleaseNotification(nrIdOf(card));
            }
            card.remove();
          }
        });
      });
    }

    function nrIdOf(card) {
      var img = card.querySelector('[data-nrc]');
      return img ? parseInt(img.getAttribute('data-nrc'), 10) : 0;
    }

    load();
  }

  /* ============================================================
     ② 年度报告（scope: all | adult）
     ============================================================ */
  function renderAnnual(scope) {
    destroy();
    var o = { scope: scope, year: new Date().getFullYear(), years: [], data: null, loading: true };
    var root = document.createElement('div');
    root.className = 'ins2 ins2-annual';
    getFeatureView().appendChild(root);
    view = { el: root };

    function load() {
      o.loading = true;
      render();
      var url = '/api/stats/annual?year=' + o.year + '&type=' + (scope === 'adult' ? 'adult' : 'exclude');
      fetch(url).then(function (r) { return r.json(); }).then(function (d) {
        o.data = (d && d.code === 0 && d.data) || null;
        if (o.data && Array.isArray(o.data.availableYears)) {
          o.years = o.data.availableYears;
          if (o.years.length && o.years.indexOf(o.year) === -1) o.year = o.years[0];
        }
        o.loading = false;
        render();
      }).catch(function () { o.loading = false; render(); });
    }

    /** 月度双序列 SVG：播放 = 折线面积，入库 = 细柱 */
    function monthChart(playsByMonth, addedByMonth) {
      var W = 720, H = 230, pl = 30, pr = 16, pt = 20, pb = 30;
      var iw = W - pl - pr, ih = H - pt - pb;
      var plays = [], added = [];
      for (var i = 1; i <= 12; i++) {
        var k = pad2(i);
        var p = (playsByMonth || []).find(function (r) { return r.month === k; });
        var a = (addedByMonth || []).find(function (r) { return r.month === k; });
        plays.push(p ? p.plays : 0);
        added.push(a ? a.added : 0);
      }
      /* 双量级归一：播放（个位数）与入库（千级）差三个数量级，共用一个 max 会把
       * 播放折线压成贴底直线。折线、柱各自用自己的峰值铺满，图例已注明各自含义。 */
      var playsMax = Math.max(1, Math.max.apply(null, plays));
      var addedMax = Math.max(1, Math.max.apply(null, added));
      var pts = plays.map(function (v, i) { return [pl + i * iw / 11, pt + ih - (v / playsMax) * ih]; });
      var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
      var area = line + ' L' + (pl + iw) + ' ' + (pt + ih) + ' L' + pl + ' ' + (pt + ih) + ' Z';
      var bars = added.map(function (v, i) {
        var h = (v / addedMax) * ih * 0.92;
        return h > 0
          ? '<rect x="' + (pl + i * iw / 11 - 7).toFixed(1) + '" y="' + (pt + ih - h).toFixed(1) + '" width="5" height="' + h.toFixed(1) + '" rx="2" class="ins2-ch-bar">' +
              '<title>' + (i + 1) + ' 月 · 入库 ' + v + ' 部</title></rect>'
          : '';
      }).join('');
      var dots = pts.map(function (p, i) {
        return '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3" class="ins2-ch-dot">' +
          '<title>' + (i + 1) + ' 月 · 播放 ' + plays[i] + ' 次</title></circle>';
      }).join('');
      var months = plays.map(function (_, i) {
        return '<text x="' + (pl + i * iw / 11).toFixed(1) + '" y="' + (H - 8) + '" class="ins2-ch-month" text-anchor="middle">' + (i + 1) + '</text>';
      }).join('');
      return '<svg class="ins2-chart" viewBox="0 0 ' + W + ' ' + H + '">' +
        '<defs><linearGradient id="ins2AreaG" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="var(--primary)" stop-opacity=".38"/>' +
        '<stop offset="1" stop-color="var(--primary)" stop-opacity="0"/></linearGradient></defs>' +
        bars +
        '<path d="' + area + '" fill="url(#ins2AreaG)"/>' +
        '<path d="' + line + '" class="ins2-ch-line"/>' + dots + months +
        '</svg>' +
        '<div class="ins2-legend"><span class="lg-line">播放次数（峰值 ' + playsMax + '）</span><span class="lg-bar">入库新增（峰值 ' + addedMax + '）</span></div>';
    }

    function render() {
      var d = o.data;
      var head =
        '<div class="ins2-hero">' +
          '<span class="ins2-emblem">' + svg('chart', 26) + '</span>' +
          '<div class="ins2-hero-txt"><h2>年度报告</h2><p>' + (scope === 'adult' ? '你的隐私观影年历 · 仅 AV/里番' : '你的全年观影年历') + '</p></div>' +
          scopeBadge(scope) +
        '</div>';

      var years = '<div class="ins2-tabs">' + (o.years.length ? o.years.slice(0, 8).map(function (y) {
        return '<button class="ins2-tab' + (o.year === y ? ' is-on' : '') + '" data-year="' + y + '">' + y + '</button>';
      }).join('') : '') + '</div>';

      if (o.loading) {
        root.innerHTML = head + years + '<div class="ins2-empty is-loading">' + svg('refresh', 22) + '<b>正在生成年度档案…</b></div>';
        bindYears();
        return;
      }
      if (!d) {
        root.innerHTML = head + years + '<div class="ins2-empty">' + svg('chart', 26) + '<b>这一年还没有记录</b><span>看几部、入几部，明年就有故事了</span></div>';
        bindYears();
        return;
      }

      var s = d.watchSummary || {};
      var addedTotal = (d.addedByMonth || []).reduce(function (a, r) { return a + (r.added || 0); }, 0);
      var mosaic = (d.topMovies || []).slice(0, 10).map(function (m, i) {
        var u = posterUrl(m);
        return u ? '<img src="' + esc(u) + '" alt="" loading="lazy" style="--i:' + i + '" data-mid="' + m.id + '" draggable="false">' : '';
      }).join('');

      var stats =
        '<div class="ins2-stats">' +
          '<div class="ins2-stat" style="--i:0"><b data-cu="' + (s.totalPlays || 0) + '">0</b><span>总观看次数</span></div>' +
          '<div class="ins2-stat" style="--i:1"><b data-cu="' + Math.round((s.totalMinutes || 0) / 60) + '" data-suffix=" h">0</b><span>累计时长</span></div>' +
          '<div class="ins2-stat" style="--i:2"><b data-cu="' + (s.uniqueMovies || 0) + '">0</b><span>看过影片</span></div>' +
          '<div class="ins2-stat" style="--i:3"><b data-cu="' + addedTotal + '">0</b><span>新增入库</span></div>' +
        '</div>';

      var actressMax = ((d.topActresses || [])[0] && d.topActresses[0].playCount) || 1;
      var actressRows = (d.topActresses || []).slice(0, 8).map(function (a, i) {
        var av = a.avatar
          ? '<img src="' + esc(a.avatar) + '" alt="" loading="lazy">'
          : '<span>' + esc((a.name || '?').slice(0, 1)) + '</span>';
        return '<div class="ins2-rank" style="--i:' + i + '">' +
          '<i class="ins2-rank-no">' + (i + 1) + '</i>' +
          '<span class="ins2-rank-av">' + av + '</span>' +
          '<span class="ins2-rank-name">' + esc(a.name) + '</span>' +
          '<span class="ins2-rank-bar"><b style="width:' + Math.round(a.playCount / actressMax * 100) + '%"></b></span>' +
          '<b class="ins2-rank-val">' + a.playCount + '</b>' +
        '</div>';
      }).join('');

      var tagMax = Math.max.apply(null, [1].concat((d.topTags || []).map(function (t) { return t.playCount || 0; })));
      var tagCloud = (d.topTags || []).slice(0, 14).map(function (t) {
        var scale = 0.82 + 0.5 * (t.playCount / tagMax);
        return '<span class="ins2-tag" style="font-size:' + scale.toFixed(2) + 'em">' + esc(t.name) + '<i>' + t.playCount + '</i></span>';
      }).join('');

      var topMovies = (d.topMovies || []).slice(0, 8).map(function (m, i) {
        var u = posterUrl(m);
        return '<button class="ins2-movie" style="--i:' + i + '" data-mid="' + m.id + '">' +
          '<span class="ins2-movie-poster">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy">' : '') + '<b>' + (i + 1) + '</b></span>' +
          '<span class="ins2-movie-meta"><b>' + esc(m.title || m.avid || '') + '</b><i>' + (m.avid ? esc(m.avid) + ' · ' : '') + '看了 ' + m.playCount + ' 次</i></span>' +
        '</button>';
      }).join('');

      root.innerHTML =
        head + years +
        '<div class="ins2-annual-hero">' +
          '<div class="ins2-annual-year"><b>' + o.year + '</b><span>' + (scope === 'adult' ? 'PRIVATE SCREENING' : 'ANNUAL SCREENING') + '</span></div>' +
          '<div class="ins2-annual-mosaic">' + (mosaic || '<span class="ins2-annual-mosaic-empty">海报墙虚位以待</span>') + '</div>' +
        '</div>' +
        stats +
        ((s.totalPlays || 0) === 0 && addedTotal === 0
          ? '<div class="ins2-empty" style="padding:26px 20px;"><b>' +
              (scope === 'adult' ? '这一年还没有隐私观影记录' : '这一年还没有一般向观影 / 入库记录') + '</b><span>' +
              (scope === 'adult' ? '看几部 AV / 里番，明年就有故事了' : '影视 / 动漫 / 漫画 / 小说的记录会汇到这里；成人内容的年历在隐私版') +
            '</span></div>'
          : '') +
        '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('chart', 15) + '<b>月度节奏</b><span>面积 = 播放 · 细柱 = 入库</span></div>' + monthChart(d.playsByMonth, d.addedByMonth) + '</div>' +
        ((d.topActresses || []).length ? '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('user', 15) + '<b>年度演员</b><span>按播放次数</span></div>' + actressRows + '</div>' : '') +
        ((d.topTags || []).length ? '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('chart', 15) + '<b>年度口味</b><span>标签气泡，越大越爱</span></div><div class="ins2-tagcloud">' + tagCloud + '</div></div>' : '') +
        ((d.topMovies || []).length ? '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('play', 15) + '<b>年度最常放映</b><span>点海报看详情</span></div><div class="ins2-movies">' + topMovies + '</div></div>' : '');

      root.querySelectorAll('[data-cu]').forEach(function (el) {
        countUp(el, parseInt(el.dataset.cu, 10) || 0, el.dataset.suffix || '');
      });
      bindYears();
      root.querySelectorAll('[data-mid]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (typeof window.showMovieDetail === 'function') window.showMovieDetail(parseInt(b.dataset.mid, 10));
        });
      });
    }

    function bindYears() {
      root.querySelectorAll('[data-year]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (o.year === parseInt(b.dataset.year, 10)) return;
          o.year = parseInt(b.dataset.year, 10);
          load();
        });
      });
    }

    load();
  }

  /* ============================================================
     ③ 刮削失败（scope: all | adult）
     ============================================================ */
  function renderScrapeFailures(scope) {
    destroy();
    var o = { scope: scope, list: [], reason: null, loading: true, pollTimer: null };
    var root = document.createElement('div');
    root.className = 'ins2 ins2-fail';
    getFeatureView().appendChild(root);
    view = { el: root };

    function load() {
      o.loading = true;
      render();
      var url = '/api/scanner/failures' + (scope === 'adult' ? '?privacy=adult' : scope === 'all' ? '?privacy=exclude' : '');
      fetch(url).then(function (r) { return r.json(); }).then(function (d) {
        o.list = (d && d.code === 0 && d.data) || [];
        o.loading = false;
        setSidebarCount('countFailures', o.list.length);
        render();
      }).catch(function () { o.loading = false; render(); });
    }

    function pollJob() {
      if (o.pollTimer) clearInterval(o.pollTimer);
      o.pollTimer = setInterval(function () {
        fetch('/api/scanner/rescrape-failed/status').then(function (r) { return r.json(); }).then(function (d) {
          var st = root.querySelector('#ins2JobLine');
          var j = (d && d.data) || null;
          if (j && j.running) {
            if (st) st.textContent = '重刮中 ' + j.current + '/' + j.total + ' · 成功 ' + j.success + ' · 仍失败 ' + j.stillFailed;
          } else {
            clearInterval(o.pollTimer); o.pollTimer = null;
            if (st) st.textContent = '';
            if (j && j.total) load();
          }
        }).catch(function () { /* 忽略 */ });
      }, 1500);
    }

    function render() {
      var byReason = {};
      o.list.forEach(function (f) {
        var k = String(f.error || '未知原因').slice(0, 60);
        byReason[k] = (byReason[k] || 0) + 1;
      });
      var reasons = Object.keys(byReason).sort(function (a, b) { return byReason[b] - byReason[a]; });

      var head =
        '<div class="ins2-hero">' +
          '<span class="ins2-emblem is-warn">' + svg('alert', 26) + '</span>' +
          '<div class="ins2-hero-txt"><h2>刮削失败' + (scope === 'adult' ? ' · 隐私' : '') + '</h2>' +
          '<p>共 <b>' + o.list.length + '</b> 条待处理 · ' + reasons.length + ' 类原因</p></div>' +
          scopeBadge(scope) +
          '<div class="ins2-hero-acts">' +
            '<button class="ins2-act" id="ins2Rescrape">' + svg('refresh', 14) + ' 一键重刮</button>' +
          '</div>' +
        '</div>' +
        '<div class="ins2-jobline" id="ins2JobLine"></div>';

      var chips = '<div class="ins2-chipwrap"><div class="ins2-chiprow">' +
        '<button class="ins2-chip' + (!o.reason ? ' is-on' : '') + '" data-reason="">全部 <b>' + o.list.length + '</b></button>' +
        reasons.slice(0, 12).map(function (k) {
          return '<button class="ins2-chip' + (o.reason === k ? ' is-on' : '') + '" data-reason="' + esc(k) + '">' + esc(k) + ' <b>' + byReason[k] + '</b></button>';
        }).join('') + '</div></div>';

      var list = o.list.filter(function (f) {
        return !o.reason || String(f.error || '未知原因').slice(0, 60) === o.reason;
      }).slice(0, 200).map(function (f, i) {
        var t = f.lastAttempt ? new Date(f.lastAttempt) : null;
        return '<div class="ins2-fail-card" style="--i:' + i + '">' +
          '<span class="ins2-fail-ic">' + svg('alert', 16) + '</span>' +
          '<span class="ins2-fail-meta">' +
            '<b>' + esc(f.title || f.fileName || '') + '</b>' +
            '<i>' + esc(f.error || '未知原因') + '</i>' +
            '<em>' + esc(f.hostPath || f.filePath || '') + (t ? ' · ' + (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) : '') + '</em>' +
          '</span>' +
        '</div>';
      }).join('');

      var body = o.loading
        ? '<div class="ins2-empty is-loading">' + svg('refresh', 22) + '<b>正在读取失败记录…</b></div>'
        : (o.list.length ? '<div class="ins2-fail-list">' + list + '</div>'
          : '<div class="ins2-empty is-ok">' + svg('check', 26) + '<b>' +
              (scope === 'adult' ? '隐私库刮削零失败' : '一般向刮削零失败') + '</b><span>' +
              (scope === 'adult'
                ? 'AV / 里番的元数据都是齐的'
                : '当前一般向库里没有待处理的刮削失败（成人内容的失败项在隐私版）') +
              '</span></div>');

      root.innerHTML = head + (o.list.length ? chips : '') + body;

      var btn = root.querySelector('#ins2Rescrape');
      if (btn) btn.addEventListener('click', function () {
        fetch('/api/scanner/rescrape-failed', { method: 'POST' }).then(function () { pollJob(); }).catch(function () { /* 忽略 */ });
      });
      root.querySelectorAll('[data-reason]').forEach(function (b) {
        b.addEventListener('click', function () {
          o.reason = b.dataset.reason || null;
          render();
        });
      });
    }

    load();
  }

  /* ============================================================
     ④ 海报健康（scope: all | adult）
     ============================================================ */
  function renderPosterHealth(scope) {
    destroy();
    var o = { scope: scope, report: null, dupData: null, level: null, loading: true, pollTimer: null };
    var root = document.createElement('div');
    root.className = 'ins2 ins2-ph';
    getFeatureView().appendChild(root);
    view = { el: root };

    var privacyQ = scope === 'adult' ? '?privacy=adult' : scope === 'all' ? '?privacy=exclude' : '';
    var LEVEL_COLOR = { ok: 'var(--ok)', suspect: 'var(--warn)', bad: 'var(--danger)', missing: 'var(--text-muted)' };
    var LEVEL_LABEL = { ok: '健康', suspect: '可疑', bad: '待换', missing: '缺失' };

    function load() {
      o.loading = true;
      render();
      Promise.all([
        fetch('/api/movie/poster-health/report' + privacyQ).then(function (r) { return r.json(); }),
        fetch('/api/movie/poster-health' + privacyQ).then(function (r) { return r.json(); })
      ]).then(function (rs) {
        o.report = (rs[0] && rs[0].code === 0 && rs[0].data) || null;
        o.dupData = (rs[1] && rs[1].code === 0 && rs[1].data) || null;
        o.loading = false;
        var items = (o.report && o.report.items) || [];
        setSidebarCount('countPosterHealth', items.length);
        render();
      }).catch(function () { o.loading = false; render(); });
    }

    function donut(rep) {
      var total = Math.max(1, rep.total || 1);
      var segs = [['ok', rep.ok || 0], ['suspect', rep.suspect || 0], ['bad', rep.bad || 0], ['missing', rep.missing || 0]];
      var R = 74, C = 2 * Math.PI * R;
      var off = 0, arcs = '';
      segs.forEach(function (s) {
        if (!s[1]) return;
        var frac = s[1] / total;
        var dash = (frac * C).toFixed(1);
        arcs += '<circle cx="90" cy="90" r="' + R + '" fill="none" stroke="' + LEVEL_COLOR[s[0]] + '" ' +
          'stroke-width="16" stroke-dasharray="' + dash + ' ' + (C - dash).toFixed(1) + '" ' +
          'stroke-dashoffset="' + (-off).toFixed(1) + '" transform="rotate(-90 90 90)"/>';
        off += frac * C;
      });
      var score = Math.round((rep.ok || 0) / total * 100);
      return '<div class="ins2-donut"><svg viewBox="0 0 180 180">' +
        '<circle cx="90" cy="90" r="' + R + '" fill="none" stroke="rgba(128,128,128,.14)" stroke-width="16"/>' +
        arcs + '</svg>' +
        '<div class="ins2-donut-c"><b data-cu="' + score + '" data-suffix="%">0%</b><span>封面健康分</span></div></div>';
    }

    function reasonBars(items) {
      var by = {};
      items.forEach(function (it) {
        var k = it.reason || '未知';
        by[k] = by[k] || { n: 0, level: it.level };
        by[k].n++;
      });
      var arr = Object.keys(by).map(function (k) { return { k: k, n: by[k].n, level: by[k].level }; })
        .sort(function (a, b) { return b.n - a.n; }).slice(0, 7);
      var max = Math.max.apply(null, [1].concat(arr.map(function (x) { return x.n; })));
      return arr.map(function (x, i) {
        return '<div class="ins2-rbar" style="--i:' + i + '">' +
          '<span class="ins2-rbar-dot" style="background:' + (LEVEL_COLOR[x.level] || 'var(--text-muted)') + '"></span>' +
          '<span class="ins2-rbar-name">' + esc(x.k) + '</span>' +
          '<span class="ins2-rbar-bar"><b style="width:' + Math.round(x.n / max * 100) + '%"></b></span>' +
          '<b class="ins2-rbar-n">' + x.n + '</b>' +
        '</div>';
      }).join('');
    }

    function pollJob() {
      if (o.pollTimer) clearInterval(o.pollTimer);
      o.pollTimer = setInterval(function () {
        fetch('/api/movie/poster-health/repair/status').then(function (r) { return r.json(); }).then(function (d) {
          var st = root.querySelector('#ins2PhJob');
          var j = (d && d.data) || null;
          if (j && j.running) {
            if (st) st.textContent = '修复中 ' + j.done + '/' + j.total + ' · 成功 ' + j.ok + ' · 失败 ' + j.fail;
          } else {
            clearInterval(o.pollTimer); o.pollTimer = null;
            if (st) st.textContent = '';
            if (j && j.total) load();
          }
        }).catch(function () { /* 忽略 */ });
      }, 1500);
    }

    function render() {
      var rep = o.report;
      var head =
        '<div class="ins2-hero">' +
          '<span class="ins2-emblem">' + svg('image', 26) + '</span>' +
          '<div class="ins2-hero-txt"><h2>海报健康' + (scope === 'adult' ? ' · 隐私' : '') + '</h2>' +
          '<p>' + (rep ? '共体检 <b>' + rep.total + '</b> 张封面' : '全库封面体检') + '</p></div>' +
          scopeBadge(scope) +
          '<div class="ins2-hero-acts">' +
            '<button class="ins2-act" id="ins2PhFixAll">' + svg('wrench', 14) + ' 一键修复待换</button>' +
          '</div>' +
        '</div>' +
        '<div class="ins2-jobline" id="ins2PhJob"></div>';

      if (o.loading) {
        root.innerHTML = head + '<div class="ins2-empty is-loading">' + svg('refresh', 22) + '<b>正在逐张体检封面…</b></div>';
        bindFixAll();
        return;
      }
      if (!rep) {
        root.innerHTML = head + '<div class="ins2-empty">' + svg('image', 26) + '<b>体检数据不可用</b></div>';
        bindFixAll();
        return;
      }

      var items = (rep.items || []).filter(function (it) { return it.level !== 'ok'; });
      var filtered = o.level ? items.filter(function (it) { return it.level === o.level; }) : items;

      var legend = '<div class="ins2-legend-row">' + ['ok', 'suspect', 'bad', 'missing'].map(function (lv) {
        return '<button class="ins2-lg' + (o.level === lv ? ' is-on' : '') + '" data-level="' + lv + '">' +
          '<i style="background:' + LEVEL_COLOR[lv] + '"></i>' + LEVEL_LABEL[lv] + ' <b>' + (rep[lv] || 0) + '</b></button>';
      }).join('') + '</div>';

      var dups = (o.dupData && o.dupData.duplicateGroups) || [];
      var dupHtml = dups.length
        ? '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('image', 15) + '<b>多部共用同一张封面</b><span>' + dups.length + ' 组 · 点海报看详情</span></div>' +
          '<div class="ins2-dups">' + dups.slice(0, 6).map(function (g, i) {
            var covers = (g.movies || []).slice(0, 4).map(function (m) {
              var u = posterUrl(m);
              return '<span class="ins2-dup-p" data-mid="' + m.id + '">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy">' : '') + '</span>';
            }).join('');
            return '<div class="ins2-dup" style="--i:' + i + '">' + covers + '<b>' + g.count + ' 部共用</b></div>';
          }).join('') + '</div></div>'
        : '';

      var grid = filtered.slice(0, 60).map(function (it, i) {
        var u = posterUrl(it);
        return '<div class="ins2-ph-card" style="--i:' + i + '" data-mid="' + it.id + '">' +
          '<span class="ins2-ph-poster">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy">' : '<i>无封面</i>') + '</span>' +
          '<span class="ins2-ph-meta">' +
            '<b>' + esc(it.title || it.fileName || '') + '</b>' +
            '<i class="is-' + it.level + '">' + esc(it.reason) + '</i>' +
            '<em>' + (it.w ? it.w + '×' + it.h : '—') + (it.bytes ? ' · ' + Math.round(it.bytes / 1024) + 'KB' : '') + '</em>' +
            '<span class="ins2-ph-acts">' +
              (it.level === 'bad' ? '<button data-fix="' + it.id + '">' + svg('wrench', 11) + ' 修复</button>' : '') +
            '</span>' +
          '</span>' +
        '</div>';
      }).join('');

      root.innerHTML =
        head + donut(rep) + legend +
        '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('alert', 15) + '<b>问题构成</b><span>按原因聚合</span></div>' + reasonBars(items) + '</div>' +
        (items.length
          ? '<div class="ins2-sec"><div class="ins2-sec-head">' + svg('image', 15) + '<b>待处理封面</b><span>' + items.length + ' 张' + (o.level ? ' · 已按状态筛选' : '') + '</span></div><div class="ins2-ph-grid">' + grid + '</div></div>'
          : ((rep.total || 0) === 0
            ? '<div class="ins2-empty"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6 h16 v14 h-16 z M4 10 h16"/></svg><b>' +
                (scope === 'adult' ? '隐私库暂无封面数据' : '一般向库暂无封面数据') + '</b><span>' +
                (scope === 'adult' ? '先去扫描 AV / 里番库' : '这个库里还没有影片；成人内容的封面体检在隐私版') +
              '</span></div>'
            : '<div class="ins2-empty is-ok">' + svg('check', 26) + '<b>封面全部健康</b><span>每一张都是标准海报规格</span></div>')) +
        dupHtml;

      root.querySelectorAll('[data-cu]').forEach(function (el) {
        countUp(el, parseInt(el.dataset.cu, 10) || 0, el.dataset.suffix || '');
      });
      bindFixAll();
      root.querySelectorAll('[data-level]').forEach(function (b) {
        b.addEventListener('click', function () {
          o.level = (o.level === b.dataset.level) ? null : b.dataset.level;
          render();
        });
      });
      root.querySelectorAll('.ins2-ph-card, .ins2-dup-p').forEach(function (b) {
        b.addEventListener('click', function (ev) {
          if (ev.target.closest('button')) return;
          var mid = b.dataset.mid;
          if (mid && typeof window.showMovieDetail === 'function') window.showMovieDetail(parseInt(mid, 10));
        });
      });
      root.querySelectorAll('[data-fix]').forEach(function (b) {
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          b.textContent = '修复中…';
          fetch('/api/movie/poster-health/repair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [parseInt(b.dataset.fix, 10)] })
          }).then(function () { pollJob(); }).catch(function () { /* 忽略 */ });
        });
      });
    }

    function bindFixAll() {
      var btn = root.querySelector('#ins2PhFixAll');
      if (btn) btn.addEventListener('click', function () {
        var items = ((o.report && o.report.items) || []).filter(function (it) { return it.level === 'bad'; });
        if (!items.length) return;
        fetch('/api/movie/poster-health/repair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: items.map(function (it) { return it.id; }), includeLocked: false })
        }).then(function () { pollJob(); }).catch(function () { /* 忽略 */ });
      });
    }

    load();
  }

  /* ---------- 导出 ---------- */
  window.InsightsV2 = {
    newReleases: renderNewReleases,
    annual: renderAnnual,
    scrapeFailures: renderScrapeFailures,
    posterHealth: renderPosterHealth
  };
})();

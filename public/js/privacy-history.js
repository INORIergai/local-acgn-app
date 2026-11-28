/* ============================================================
   privacy-history.js · 隐私内容观看记录（2026-11-28）
   ------------------------------------------------------------
   位置：档案与清单 → 隐私内容观看记录（data-adult，随锁隐藏）。
   数据：/api/stats/watch-history?privacy=adult（新接口）。
   特色（对标开源影视 App 历史记录功能的调研结论）：
     · Continue Watching 行（Jellyfin/Plex/Netflix 的续播进度条）
     · 「第 N 次观看」重看徽标（Plex play count 语义）
     · 连续观看天数 streak + 重看率（Trakt 风格统计）
     · 12 周热力条 + 按日分组观看活动（Netflix Viewing activity 式）
   动效纪律：单一曲线、入场错峰一次、数字用一次性 count-up。
   ============================================================ */
(function () {
  'use strict';

  var EASE = 'cubic-bezier(0.33, 1, 0.68, 1)';

  function posterUrl(m) {
    var fn = window.getPosterUrl;
    if (typeof fn === 'function') { try { return fn(m) || ''; } catch (e) { /* 落到本地实现 */ } }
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
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtMin(min) {
    if (min >= 600) return (min / 60).toFixed(1) + ' 小时';
    return Math.round(min) + ' 分钟';
  }
  function fmtDur(sec) {
    if (!sec || sec <= 0) return '—';
    var m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return m + ':' + pad2(s);
  }
  function fmtDayLabel(key) {
    var p = key.split('-');
    var today = new Date();
    var tk = today.getFullYear() + '-' + pad2(today.getMonth() + 1) + '-' + pad2(today.getDate());
    if (key === tk) return '今天';
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var yesterday = new Date(today.getTime() - 86400000);
    if (d.toDateString() === yesterday.toDateString()) return '昨天';
    var week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return (Number(p[1]) + '月' + Number(p[2]) + '日 · ' + week[d.getDay()]);
  }

  var TYPE_LABEL = { jav: 'AV', anime: '里番', film: '影视', cartoon: '动漫', comic: '漫画', novel: '小说' };

  /** 一次性 count-up（遵循动效纪律：单曲线，不回弹） */
  function countUp(el, target, suffix) {
    if (!el) return;
    var t0 = null, DUR = 700;
    function step(ts) {
      if (!t0) t0 = ts;
      var p = Math.min(1, (ts - t0) / DUR);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * eased) + (suffix || '');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  /** SVG 图标（线性，无 emoji） */
  function svgIcon(name, size) {
    var d = {
      play: 'M8 5 L19 12 L8 19 Z',
      clock: 'M12 3 a9 9 0 1 0 0 18 a9 9 0 1 0 0 -18 M12 7 v5 l4 2',
      fire: 'M12 3 c1 3 5 4 5 9 a5 5 0 0 1 -10 0 c0 -2 1 -3 2 -4 c0 2 1 3 2 3 c1 0 2 -1 1 -8z',
      repeat: 'M4 12 a8 8 0 0 1 14 -5 M20 12 a8 8 0 0 1 -14 5 M18 3 v4 h-4 M6 21 v-4 h4',
      cal: 'M4 6 h16 v14 h-16 z M4 10 h16 M8 3 v5 M16 3 v5',
      resume: 'M5 4 v16 M9 5 h8 a2 2 0 0 1 2 2 v10 a2 2 0 0 1 -2 2 h-8 z'
    }[name] || '';
    return '<svg width="' + (size || 16) + '" height="' + (size || 16) + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="' + d + '"/></svg>';
  }

  /** 12 周热力条：每周一根柱（次数 ∝ 高度，深浅分层）——
   *  2026-11-28 实机验收修正：原 SVG 方格热力图在宽容器里等比放大成巨格，
   *  改为柱状条，铺满宽度且无变形。 */
  function heatStrip(byDay) {
    var map = {};
    byDay.forEach(function (d) { map[d.date] = d.count; });
    var today = new Date();
    var end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    // 本周一为最后一根柱，往前共 12 周
    var start = new Date(end.getTime() - (end.getDay() + 6) % 7 * 86400000 - 77 * 86400000);
    var weeks = [];
    var cur = new Date(start.getTime());
    for (var w = 0; w < 12; w++) {
      var sum = 0;
      for (var i = 0; i < 7; i++) {
        var key = cur.getFullYear() + '-' + pad2(cur.getMonth() + 1) + '-' + pad2(cur.getDate());
        sum += map[key] || 0;
        cur.setDate(cur.getDate() + 1);
      }
      weeks.push(sum);
    }
    var max = Math.max.apply(null, [1].concat(weeks));
    var bars = weeks.map(function (v, i) {
      var h = Math.round(v / max * 100);
      var label = v > 0 ? v : '';
      var d0 = new Date(start.getTime() + i * 7 * 86400000);
      var tip = (d0.getMonth() + 1) + '/' + d0.getDate() + ' 那周 · ' + v + ' 次';
      return '<span class="icv-wbar' + (v > 0 ? ' has-v' : '') + '" style="--h:' + h + '%;--i:' + i + '" title="' + esc(tip) + '">' +
        '<i style="height:' + h + '%"></i><b>' + label + '</b></span>';
    }).join('');
    return '<div class="icv-weekbars">' + bars + '</div>';
  }

  function statCard(icon, value, unit, label, idx) {
    return '<div class="icv-stat" style="--i:' + idx + '">' +
      '<span class="icv-stat-ic">' + svgIcon(icon, 18) + '</span>' +
      '<b data-cu="' + value + '" data-suffix="' + (unit || '') + '">0' + (unit || '') + '</b>' +
      '<span>' + esc(label) + '</span>' +
    '</div>';
  }

  function renderContinue(items) {
    if (!items || !items.length) return '';
    var cards = items.slice(0, 8).map(function (r, i) {
      var u = posterUrl(r);
      var left = Math.max(1, Math.round(((r.movieDuration || 0) - (r.duration || 0)) / 60));
      return '<button class="icv-cw-card" data-id="' + r.movieId + '" style="--i:' + i + '">' +
        '<span class="icv-cw-poster">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy" draggable="false">' : '') +
          '<span class="icv-cw-play">' + svgIcon('play', 16) + '</span>' +
          '<span class="icv-cw-bar"><i style="width:' + (r.progress || 0) + '%"></i></span>' +
        '</span>' +
        '<span class="icv-cw-meta">' +
          '<b>' + esc(r.title || r.avid || '') + '</b>' +
          '<em>还剩约 ' + left + ' 分钟 · ' + (r.progress || 0) + '%</em>' +
        '</span>' +
      '</button>';
    }).join('');
    return '<div class="icv-sec">' +
      '<div class="icv-sec-head">' + svgIcon('resume', 16) + '<b>继续观看</b><span>上次没看完的，从这里接着放</span></div>' +
      '<div class="icv-cw-row">' + cards + '</div>' +
    '</div>';
  }

  function renderGroups(groups) {
    if (!groups || !groups.length) {
      return '<div class="icv-empty">' + svgIcon('clock', 26) + '<b>这段时间还没有观看记录</b><span>去挑一部开始今晚的放映吧</span></div>';
    }
    var perMoviePlays = {};
    var html = groups.map(function (g) {
      var rows = g.items.map(function (r) {
        perMoviePlays[r.movieId] = (perMoviePlays[r.movieId] || 0) + 1;
        var n = perMoviePlays[r.movieId];
        var t = new Date(r.playTime);
        var u = posterUrl(r);
        return '<div class="icv-entry" data-id="' + r.movieId + '" tabindex="0" role="button">' +
          '<span class="icv-entry-time">' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + '</span>' +
          '<span class="icv-entry-poster">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy" draggable="false">' : '') + '</span>' +
          '<span class="icv-entry-meta">' +
            '<b>' + esc(r.title || r.avid || '') + '</b>' +
            '<i>' + esc(TYPE_LABEL[r.type] || r.type || '') + (r.avid ? ' · ' + esc(r.avid) : '') + '</i>' +
          '</span>' +
          (n >= 2 ? '<span class="icv-entry-rewatch">' + svgIcon('repeat', 12) + '第 ' + n + ' 次</span>' : '') +
          '<span class="icv-entry-dur">' + fmtDur(r.duration) + '</span>' +
        '</div>';
      }).join('');
      return '<div class="icv-daygroup">' +
        '<div class="icv-day-head"><b>' + fmtDayLabel(g.date) + '</b><span>' + g.items.length + ' 次播放</span></div>' +
        rows +
      '</div>';
    }).join('');
    return '<div class="icv-sec"><div class="icv-sec-head">' + svgIcon('cal', 16) + '<b>观看活动</b><span>按日期回看每一次放映</span></div>' + html + '</div>';
  }

  function create(mount, opts) {
    var o = opts || {};
    var state = { days: o.days || 120, data: null, loading: false };

    var root = document.createElement('div');
    root.className = 'icv-hist';
    mount.appendChild(root);

    function load() {
      state.loading = true;
      render();
      return fetch('/api/stats/watch-history-report?privacy=adult&days=' + state.days + '&limit=600')
        .then(function (r) { return r.json(); })
        .then(function (d) {
          state.data = (d && d.code === 0 && d.data) || null;
          state.loading = false;
          render();
        })
        .catch(function () { state.loading = false; render(); });
    }

    function render() {
      var d = state.data;
      var s = d && d.summary;
      var range =
        '<div class="icv-range">' +
          [7, 30, 90, 120].map(function (n) {
            return '<button class="icv-range-btn' + (state.days === n ? ' is-on' : '') + '" data-days="' + n + '">近 ' + n + ' 天</button>';
          }).join('') +
        '</div>';

      var hero = '';
      if (s) {
        hero =
          '<div class="icv-hero">' +
            statCard('play', s.totalPlays, '', '总观看次数', 0) +
            statCard('clock', s.totalMinutes, '', '累计观看时长', 1) +
            statCard('fire', s.streak, '', '连续观看天数', 2) +
            statCard('repeat', s.rewatchRate, '%', '重看率', 3) +
          '</div>';
      }

      var heat = (d && d.byDay && d.byDay.length) ? heatStrip(d.byDay) : '';

      root.innerHTML =
        '<div class="icv-hist-top">' +
          '<div class="icv-hist-title">' + svgIcon('clock', 18) + '<b>隐私观看记录</b></div>' + range +
        '</div>' +
        (state.loading && !d ? '<div class="icv-empty is-loading">正在读取观看记录…</div>' : '') +
        hero +
        (heat ? '<div class="icv-sec"><div class="icv-sec-head">' + svgIcon('cal', 16) + '<b>观看热力</b><span>近 12 周，颜色越深看得越多</span></div>' + heat + '</div>' : '') +
        renderContinue(d && d.continueWatching) +
        renderGroups(d && d.groups);

      // count-up + 事件
      root.querySelectorAll('[data-cu]').forEach(function (el) {
        countUp(el, parseInt(el.dataset.cu, 10) || 0, el.dataset.suffix || '');
      });
      root.querySelectorAll('[data-days]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (state.days === parseInt(b.dataset.days, 10)) return;
          state.days = parseInt(b.dataset.days, 10);
          load();
        });
      });
      root.querySelectorAll('.icv-cw-card, .icv-entry').forEach(function (b) {
        b.addEventListener('click', function () {
          if (typeof window.showMovieDetail === 'function') window.showMovieDetail(parseInt(b.dataset.id, 10));
        });
      });
    }

    load();
    return { el: root, refresh: load };
  }

  window.PrivacyHistory = { create: create };
})();

/* ============================================================
   ingest-calendar.js · 入库日历（2026-11-28）
   ------------------------------------------------------------
   两个未观看页共用：
     · 隐私内容 · 未观看      → privacy=adult（AV/里番）
     · 媒体库 · 全库未观看    → 分类页签（影视/动漫/漫画/小说/AV·里番）
   形态：月历网格；有入库的日期用当日海报拼 3×3 像素格，
        右上角数量角标；点击展开「当日一览」。
   动效纪律：单一物理曲线 cubic-bezier(0.33,1,0.68,1)，入场错峰一次，
            悬停只做 2px 抬升，不做弹跳。
   皮肤：全部走语义令牌（--primary/--text-muted/--border-color…），
        五套皮肤自动适配。
   ============================================================ */
(function () {
  'use strict';

  var EASE = 'cubic-bezier(0.33, 1, 0.68, 1)';

  /** 与 app.js getPosterUrl 同口径（模块可能先于 app.js 使用，自带兜底） */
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

  function pad2(n) { return String(n).padStart(2, '0'); }
  function dayKeyOf(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var WEEK = ['一', '二', '三', '四', '五', '六', '日'];
  var TYPE_LABEL = {
    jav: 'AV', anime: '里番', film: '影视', cartoon: '动漫', comic: '漫画', novel: '小说'
  };

  /**
   * 创建一个日历实例。
   * @param {HTMLElement} mount 挂载点
   * @param {object} opts
   *   privacy   'all' | 'adult' | 'exclude'
   *   types     ['jav','anime'] 等（显式页签；与 privacy 二选一即可）
   *   tabs      可选：[{key:'all'|type, label, types:[...] , privacy}] 分类页签
   *   title     可选标题（默认「入库日历」）
   */
  function create(mount, opts) {
    var o = opts || {};
    var state = {
      month: o.month || null,          // 'YYYY-MM'，null = 当月
      privacy: o.privacy || 'all',
      types: o.types || null,
      tab: (o.tabs && o.tabs.length) ? (o.tabs.find(function (t) { return t.active; }) || o.tabs[0]).key : null,
      data: null,
      openDay: null,
      loading: false
    };

    var root = document.createElement('div');
    root.className = 'icv-root';
    mount.appendChild(root);

    function currentQuery() {
      // 页签优先于 privacy/types
      if (o.tabs && o.tabs.length) {
        var t = o.tabs.find(function (x) { return x.key === state.tab; });
        if (t) return { privacy: t.privacy || 'all', types: t.types || null };
      }
      return { privacy: state.privacy, types: state.types };
    }

    function fetchMonth() {
      var q = currentQuery();
      var url = '/api/stats/ingest-calendar?perDay=9'
        + '&privacy=' + encodeURIComponent(q.privacy || 'all')
        + (state.month ? '&month=' + encodeURIComponent(state.month) : '')
        + (q.types && q.types.length ? '&types=' + encodeURIComponent(q.types.join(',')) : '');
      state.loading = true;
      render();
      return fetch(url).then(function (r) { return r.json(); }).then(function (d) {
        state.data = (d && d.code === 0 && d.data) || null;
        state.loading = false;
        render();
      }).catch(function () { state.loading = false; render(); });
    }

    function refresh() { return fetchMonth(); }

    /* ---------- 渲染 ---------- */

    function svgIcon(name, size) {
      // 只用线性 SVG 图标，不用 emoji
      var p = {
        prev: 'M15 4 L7 12 L15 20',
        next: 'M9 4 L17 12 L9 20',
        cal: 'M4 6 h16 v14 h-16 z M4 10 h16 M8 3 v5 M16 3 v5'
      }[name] || '';
      return '<svg width="' + (size || 16) + '" height="' + (size || 16) + '" viewBox="0 0 24 24" fill="none" ' +
        'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="' + p + '"/></svg>';
    }

    function cellMosaic(items) {
      if (!items || !items.length) {
        return '<div class="icv-mosaic is-empty"></div>';
      }
      /* 2026-11-29：最多 9 张，不够就留空 —— 原来用 items[min(i, len-1)]
       * 把最后一张反复贴满九宫格，看起来像「同一天入了 9 部同样的片」。 */
      var tiles = '';
      for (var i = 0; i < 9; i++) {
        if (i >= items.length) {
          tiles += '<span class="icv-tile icv-tile-blank"></span>';
          continue;
        }
        var it = items[i];
        var u = posterUrl(it);
        tiles += u
          ? '<img class="icv-tile" src="' + esc(u) + '" alt="" loading="lazy" decoding="async" draggable="false">'
          : '<span class="icv-tile icv-tile-blank"></span>';
      }
      return '<div class="icv-mosaic">' + tiles + '</div>';
    }

    function render() {
      var d = state.data;
      var q = currentQuery();

      var head =
        '<div class="icv-head">' +
          '<div class="icv-title">' +
            svgIcon('cal', 16) +
            '<b>' + esc(o.title || '入库日历') + '</b>' +
            (d ? '<span class="icv-month">' + d.year + ' 年 ' + d.month + ' 月 · 新增 ' + d.total + '</span>' : '') +
          '</div>' +
          '<div class="icv-nav">' +
            '<button class="icv-nav-btn" data-nav="prev" title="上个月">' + svgIcon('prev', 14) + '</button>' +
            '<button class="icv-nav-btn" data-nav="next" title="下个月">' + svgIcon('next', 14) + '</button>' +
          '</div>' +
        '</div>';

      var tabs = '';
      if (o.tabs && o.tabs.length) {
        tabs = '<div class="icv-tabs">' + o.tabs.map(function (t) {
          var n = (d && d.typeCounts) ? sumTypes(d.typeCounts, t.types, t.privacy) : '';
          return '<button class="icv-tab' + (state.tab === t.key ? ' is-on' : '') + '" data-tab="' + esc(t.key) + '">' +
            esc(t.label) + (n !== '' ? '<i>' + n + '</i>' : '') + '</button>';
        }).join('') + '</div>';
      }

      var week = '<div class="icv-week">' + WEEK.map(function (w) { return '<span>' + w + '</span>'; }).join('') + '</div>';

      var grid = '<div class="icv-grid">';
      if (d) {
        var first = new Date(d.year, d.month - 1, 1);
        var lead = (first.getDay() + 6) % 7;                 // 周一为 0
        var dayCount = new Date(d.year, d.month, 0).getDate();
        var i;
        for (i = 0; i < lead; i++) grid += '<div class="icv-cell is-pad"></div>';
        for (i = 1; i <= dayCount; i++) {
          var key = d.year + '-' + pad2(d.month) + '-' + pad2(i);
          var bucket = d.days[key];
          var cls = 'icv-cell' + (bucket ? ' has-items' : '') + (key === d.today ? ' is-today' : '') +
            (state.openDay === key ? ' is-open' : '');
          grid += '<button class="' + cls + '" data-day="' + key + '"' + (bucket ? '' : ' disabled') + '>' +
            '<span class="icv-daynum">' + i + '</span>' +
            (bucket ? cellMosaic(bucket.items) : '<div class="icv-mosaic is-empty"></div>') +
            (bucket ? '<span class="icv-badge">' + bucket.count + '</span>' : '') +
            '</button>';
        }
      }
      grid += '</div>';

      var detail = '';
      if (state.openDay && d && d.days[state.openDay]) {
        var b = d.days[state.openDay];
        var cards = b.items.map(function (it, idx) {
          var u = posterUrl(it);
          return '<button class="icv-card" data-id="' + it.id + '" style="--i:' + idx + '">' +
            '<span class="icv-card-poster">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy" draggable="false">' : '') + '</span>' +
            '<span class="icv-card-meta">' +
              '<b>' + esc(it.title) + '</b>' +
              (it.avid ? '<i>' + esc(it.avid) + '</i>' : '') +
              '<em>' + esc(TYPE_LABEL[it.type] || it.type) + ' · ' + esc(new Date(it.addedTime).getHours() + ':' + pad2(new Date(it.addedTime).getMinutes())) + '</em>' +
            '</span>' +
          '</button>';
        }).join('');
        detail =
          '<div class="icv-detail">' +
            '<div class="icv-detail-head">' +
              '<b>' + esc(state.openDay) + ' · 当日新增 ' + b.count + ' 部</b>' +
              (b.count > b.items.length ? '<span class="icv-detail-more">显示前 ' + b.items.length + ' 张封面，完整清单见下方网格</span>' : '') +
              '<button class="icv-detail-close" data-close="1">' + svgIcon('prev', 12) + '</button>' +
            '</div>' +
            '<div class="icv-detail-row">' + cards + '</div>' +
          '</div>';
      }

      root.innerHTML = head + tabs + week + grid + detail;

      // 事件
      root.querySelectorAll('[data-nav]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (!d) return;
          state.month = b.dataset.nav === 'prev' ? d.prev : d.next;
          state.openDay = null;
          fetchMonth();
        });
      });
      root.querySelectorAll('[data-tab]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (state.tab === b.dataset.tab) return;
          state.tab = b.dataset.tab;
          state.openDay = null;
          fetchMonth();
        });
      });
      root.querySelectorAll('[data-day]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.openDay = (state.openDay === b.dataset.day) ? null : b.dataset.day;
          render();
        });
      });
      root.querySelectorAll('[data-close]').forEach(function (b) {
        b.addEventListener('click', function () { state.openDay = null; render(); });
      });
      root.querySelectorAll('.icv-card').forEach(function (b) {
        b.addEventListener('click', function () {
          if (typeof window.showMovieDetail === 'function') window.showMovieDetail(parseInt(b.dataset.id, 10));
        });
      });
    }

    function sumTypes(counts, types, privacy) {
      var n = 0;
      if (types && types.length) {
        types.forEach(function (t) { n += counts[t] || 0; });
        return n;
      }
      if (privacy === 'adult') return (counts.jav || 0) + (counts.anime || 0);
      if (privacy === 'exclude') {
        Object.keys(counts).forEach(function (k) {
          if (k !== 'jav' && k !== 'anime') n += counts[k];
        });
        return n;
      }
      Object.keys(counts).forEach(function (k) { n += counts[k]; });
      return n;
    }

    fetchMonth();
    return { el: root, refresh: refresh, setTab: function (k) { state.tab = k; return fetchMonth(); } };
  }

  window.IngestCalendar = { create: create };
})();

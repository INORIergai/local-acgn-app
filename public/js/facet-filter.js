/* ============================================================
   CinemaVault v4.0 · facet-filter.js —— 多维即时聚合切片筛选器 (Facet 2.0)
   - 解决作用域断层，基于全局 _rawViewMovies / currentMovies 过滤；
   - 严格遵循隐私隔离：公开库自动隐藏成人切片，隐私组自动匹配成人维度；
   - 非网格视图（设置/年报/演员）自动隐蔽；
   - 支持 [库类型] + [评分] + [观看状态] 自由组合，带一键重置与匹配数反馈。
   ============================================================ */
(function (global) {
  'use strict';

  var state = {
    type: 'all',
    minScore: 0,
    watchStatus: 'all', // all | unwatched | watched | favorite
    /** 2026-11-29：排序切片（默认 / 入库新→旧 / 入库旧→新 / 发行新→旧 / 名称 / 体积 / 评分 / 时长） */
    sort: 'default',
    cardLayout: localStorage.getItem('cvBookLayoutMode') || 'auto', // auto | portrait | placard | stage
    currentView: 'movies',
    activeCount: 0
  };

  /* round127 · bug2：成人/隐私视图的完整名单。
     以前只认 movies-adult / jav / anime 三个，导致
     recent-adult / hot-adult / random-adult / guess-adult / unwatched-adult
     被当成公开视图渲染「影视/动漫/漫画/小说」胶囊，并允许用这些类型切片，
     切完就会把小说漫画渲进隐私板块。 */
  var ADULT_VIEWS = ['movies-adult', 'jav', 'anime',
    'recent-adult', 'hot-adult', 'random-adult', 'guess-adult', 'unwatched-adult'];

  function isAdultViewName(view) {
    return ADULT_VIEWS.indexOf(String(view || '')) >= 0;
  }

  /* round127 · bug2：只有 jav/anime 才是隐私内容，其余一律不算。 */
  function isAdultItem(m) {
    return ['jav', 'anime'].indexOf(String((m && m.type) || 'jav').toLowerCase()) >= 0;
  }

  function initFacetFilter() {
    var host = document.getElementById('facetFilterBar');
    if (!host) {
      var toolbar = document.querySelector('.toolbar');
      if (toolbar && toolbar.parentNode) {
        host = document.createElement('div');
        host.id = 'facetFilterBar';
        host.className = 'facet-filter-bar';
        toolbar.parentNode.insertBefore(host, toolbar.nextSibling);
      }
    }
    if (!host) return;

    render(host);
  }

  function onViewChanged(view) {
    state.currentView = view || 'movies';
    // 切换视图时清空切片，避免旧条件污染新视图
    state.type = 'all';
    state.minScore = 0;
    state.watchStatus = 'all';
    state.sort = 'default';
    var host = document.getElementById('facetFilterBar');
    if (host) render(host);
  }

  function render(host) {
    if (!host) host = document.getElementById('facetFilterBar');
    if (!host) return;

    // 隐私与成人视图判断
    var isAdultView = isAdultViewName(state.currentView);
    var isAdultHidden = typeof window.isAdultNavHidden === 'function' ? window.isAdultNavHidden() : false;

    var isFiltered = state.type !== 'all' || state.minScore > 0 || state.watchStatus !== 'all' || state.sort !== 'default';

    // 根据公开/隐私环境渲染合法的库类型胶囊
    var typePillsHtml = '';
    if (isAdultView) {
      // 隐私组：只展示全部 / AV / 里番
      typePillsHtml = `
        <button class="f-pill ${state.type === 'all' ? 'active' : ''}" data-val="all">全部</button>
        <button class="f-pill ${state.type === 'jav' ? 'active' : ''}" data-val="jav">AV</button>
        <button class="f-pill ${state.type === 'anime' ? 'active' : ''}" data-val="anime">里番</button>
      `;
    } else {
      // 公开组：严密隐藏成人内容，只展示普通向库
      typePillsHtml = `
        <button class="f-pill ${state.type === 'all' ? 'active' : ''}" data-val="all">全部</button>
        <button class="f-pill ${state.type === 'film' ? 'active' : ''}" data-val="film">影视</button>
        <button class="f-pill ${state.type === 'cartoon' ? 'active' : ''}" data-val="cartoon">动漫</button>
        <button class="f-pill ${state.type === 'comic' ? 'active' : ''}" data-val="comic">漫画</button>
        <button class="f-pill ${state.type === 'novel' ? 'active' : ''}" data-val="novel">小说</button>
      `;
    }

    var html = `
      <div class="facet-wrap">
        <div class="facet-group" data-dim="type" title="按库类型切片">
          <span class="facet-label">库</span>
          ${typePillsHtml}
        </div>

        <div class="facet-group" data-dim="score" title="按评分切片">
          <span class="facet-label">评分</span>
          <button class="f-pill ${state.minScore === 0 ? 'active' : ''}" data-val="0">全部</button>
          <button class="f-pill ${state.minScore === 4.5 ? 'active' : ''}" data-val="4.5">★ 4.5+</button>
          <button class="f-pill ${state.minScore === 4.0 ? 'active' : ''}" data-val="4.0">★ 4.0+</button>
          <button class="f-pill ${state.minScore === 3.0 ? 'active' : ''}" data-val="3.0">★ 3.0+</button>
        </div>

        <div class="facet-group" data-dim="watch" title="按观看/收藏状态切片">
          <span class="facet-label">状态</span>
          <button class="f-pill ${state.watchStatus === 'all' ? 'active' : ''}" data-val="all">全部</button>
          <button class="f-pill ${state.watchStatus === 'unwatched' ? 'active' : ''}" data-val="unwatched">未看</button>
          <button class="f-pill ${state.watchStatus === 'watched' ? 'active' : ''}" data-val="watched">已看</button>
          <button class="f-pill ${state.watchStatus === 'favorite' ? 'active' : ''}" data-val="favorite">收藏</button>
        </div>

        <div class="facet-group" data-dim="sort" title="排序方式（立即生效，不需要重新加载）">
          <span class="facet-label">排序</span>
          <button class="f-pill ${state.sort === 'default' ? 'active' : ''}" data-val="default">默认</button>
          <button class="f-pill ${state.sort === 'added-desc' ? 'active' : ''}" data-val="added-desc" title="最近入库的排前面">入库↓</button>
          <button class="f-pill ${state.sort === 'added-asc' ? 'active' : ''}" data-val="added-asc" title="最早入库的排前面">入库↑</button>
          <button class="f-pill ${state.sort === 'release-desc' ? 'active' : ''}" data-val="release-desc" title="按发行日期从新到旧">发行↓</button>
          <button class="f-pill ${state.sort === 'title-asc' ? 'active' : ''}" data-val="title-asc" title="按名称升序">A→Z</button>
          <button class="f-pill ${state.sort === 'title-desc' ? 'active' : ''}" data-val="title-desc" title="按名称降序">Z→A</button>
          <button class="f-pill ${state.sort === 'size-desc' ? 'active' : ''}" data-val="size-desc" title="文件体积从大到小">体积↓</button>
          <button class="f-pill ${state.sort === 'score-desc' ? 'active' : ''}" data-val="score-desc" title="评分从高到低">评分↓</button>
          <button class="f-pill ${state.sort === 'duration-desc' ? 'active' : ''}" data-val="duration-desc" title="时长从长到短">时长↓</button>
        </div>

        ${!isAdultView ? `
        <div class="facet-group" data-dim="layout" title="切换书籍与综合卡片的美化展示版式">
          <span class="facet-label">版式</span>
          <button class="f-pill ${(state.cardLayout === 'auto' || state.cardLayout === 'portrait') ? 'active' : ''}" data-val="portrait" title="竖版封面网格，适合漫画与小说">竖版</button>
          <button class="f-pill ${state.cardLayout === 'placard' ? 'active' : ''}" data-val="placard" title="左侧封面、右侧书籍信息的横向展签">展签</button>
          <button class="f-pill ${state.cardLayout === 'stage' ? 'active' : ''}" data-val="stage" title="宽幅封面网格，适合影片">宽幅</button>
        </div>
        ` : ''}

        ${isFiltered ? `
          <button type="button" class="facet-reset-btn" id="facetResetBtn" title="清空全部筛选条件">
            ✕ 清除切片
          </button>
        ` : ''}
      </div>
    `;

    host.innerHTML = html;
    bindEvents(host);
    // r88：每个切片组的滑动指示背板就位（瞬时对位）
    if (window.mvInitSlidePill) {
      requestAnimationFrame(function () {
        host.querySelectorAll('.facet-group').forEach(function (grp) { window.mvInitSlidePill(grp); });
      });
    }
  }

  function bindEvents(host) {
    function updateResetBtnVisibility() {
      var isFiltered = state.type !== 'all' || state.minScore > 0 || state.watchStatus !== 'all' || state.sort !== 'default';
      var existing = host.querySelector('#facetResetBtn');
      if (isFiltered && !existing) {
        var wrap = host.querySelector('.facet-wrap');
        if (wrap) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'facet-reset-btn';
          btn.id = 'facetResetBtn';
          btn.textContent = '✕ 清除切片';
          btn.addEventListener('click', onResetClick);
          wrap.appendChild(btn);
        }
      } else if (!isFiltered && existing) {
        existing.remove();
      }
    }

    function onResetClick() {
      state.type = 'all';
      state.minScore = 0;
      state.watchStatus = 'all';
      state.sort = 'default';
      host.querySelectorAll('.facet-group').forEach(function (grp) {
        /* 排序组的「默认」用的是 data-val="default"，原来只找 all/0 找不到，
           于是清除切片后排序按钮仍高亮、也没回到默认序。 */
        var first = grp.querySelector('.f-pill[data-val="all"], .f-pill[data-val="0"], .f-pill[data-val="default"]');
        if (first) {
          if (window.mvSlidePillTo) window.mvSlidePillTo(first);
          grp.querySelectorAll('.f-pill').forEach(function (p) {
            p.classList.toggle('active', p === first);
          });
        }
      });
      updateResetBtnVisibility();
      applyFilter();
    }

    host.querySelectorAll('.facet-group').forEach(function (grp) {
      var dim = grp.dataset.dim;
      grp.querySelectorAll('.f-pill').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var val = btn.dataset.val;
          // r88：只移动滑块与切换 active，坚决不摧毁重构 DOM，确保 240ms 物理滑动完整呈现！
          if (window.mvSlidePillTo) window.mvSlidePillTo(btn);
          grp.querySelectorAll('.f-pill').forEach(function (p) {
            p.classList.toggle('active', p === btn);
          });

          if (dim === 'type') state.type = val;
          if (dim === 'score') state.minScore = parseFloat(val);
          if (dim === 'watch') state.watchStatus = val;
          if (dim === 'sort') state.sort = val;
          if (dim === 'layout') {
            state.cardLayout = val;
            try { localStorage.setItem('cvBookLayoutMode', val); } catch (e) {}
            if (typeof window.cvApplyBookLayoutMode === 'function') {
              window.cvApplyBookLayoutMode(val);
            }
            return;
          }

          updateResetBtnVisibility();
          applyFilter();
        });
      });
    });

    var resetBtn = host.querySelector('#facetResetBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', onResetClick);
    }
  }

  function applyFilter() {
    var rawList = window._rawViewMovies || window.currentMovies;

    /* round127 · bug2 修复（核心）：快照归属校验。
       _rawViewMovies 是全局单槽，任何视图调用 renderMovies() 都会覆盖它。
       以前这里无脑拿快照去过滤/还原，于是在「隐私内容→全部内容」里点切片，
       或点「✕ 清除切片」还原时，会把小说库/漫画库残留的列表渲进来。
       现在快照记了视图名（app.js renderMovies 里写 _rawViewMoviesView），
       视图对不上就退回 currentMovies，再对不上就干脆不动，等正常加载。 */
    var rawView = window._rawViewMoviesView || '';
    if (rawView && rawView !== state.currentView) {
      rawList = window.currentMovies;
      rawView = state.currentView;
    }
    if (!rawList || !Array.isArray(rawList)) return;

    var adultView = isAdultViewName(state.currentView);

    /* 成人视图只允许 all / jav / anime 三种切片，脏状态一律归零 */
    if (adultView && ['all', 'jav', 'anime'].indexOf(state.type) < 0) {
      state.type = 'all';
    }

    var isFiltered = state.type !== 'all' || state.minScore > 0 || state.watchStatus !== 'all' || state.sort !== 'default';

    /* 成人视图即使「无筛选」也要做类型兜底，防止快照里混着非成人条目 */
    if (adultView) {
      rawList = rawList.filter(isAdultItem);
      window._rawViewMovies = rawList;
      window._rawViewMoviesView = state.currentView;
    }

    /* 2026-11-29：排序切片与筛选解耦 —— 即使一条筛选都没开，选了排序也要重排。
       始终操作副本（slice），绝不原地改 _rawViewMovies 快照，否则还原时会串序。 */
    var list = isFiltered ? rawList.filter(function (m) {
      // 1. 类型切片
      if (state.type !== 'all') {
        var t = String(m.type || 'jav').toLowerCase();
        if (t !== state.type) return false;
      }
      // 2. 评分切片
      if (state.minScore > 0) {
        var score = m.score || m.rating || 0;
        if (score < state.minScore) return false;
      }
      // 3. 状态切片
      if (state.watchStatus === 'unwatched' && m.watched === 1) return false;
      if (state.watchStatus === 'watched' && m.watched !== 1) return false;
      if (state.watchStatus === 'favorite' && m.favorite !== 1) return false;
      return true;
    }) : rawList.slice();

    list = sortList(list, state.sort);
    state.activeCount = list.length;

    /* 未观看这类「自带条带/日历」的视图注册了专用钩子：只重渲它自己的网格段，
       不能走 renderMovies（那会把日历和时间线一起冲掉）。 */
    if (typeof window.__facetRenderHook === 'function') {
      window.__facetRenderHook(list);
    } else if (typeof window.cvApplySearchFacet === 'function' && window.cvApplySearchFacet(list)) {
      /* v6.9.35：搜索态下点了切片 → 分页跟着切片结果重算（内部已渲染第一页），
         否则分页条还是全量命中的页数，翻页会盖掉筛选结果。 */
    } else if (typeof window.renderMovies === 'function') {
      // 触发网格更新（传入 fromFilter=true 防止破坏 _rawViewMovies 快照）
      window.renderMovies(list, true);
    }
    var countEl = document.getElementById('movieCount');
    if (countEl) {
      countEl.textContent = (isFiltered ? '切片匹配 ' : '共 ') + list.length + ' 部';
    }
  }

  /* 排序实现：字段缺失一律沉底（不因为 undefined 把条目顶到最前），
     名称比较走 localeCompare('zh')，中文按拼音序而不是码点序。 */
  function sortList(list, mode) {
    if (!mode || mode === 'default') return list;
    var arr = list.slice();
    var num = function (v) { var n = Number(v); return isFinite(n) ? n : -1; };
    var nameOf = function (m) { return String((m && (m.title || m.fileName)) || ''); };
    var cmp = {
      'added-desc': function (a, b) { return num(b.addedTime) - num(a.addedTime); },
      'added-asc': function (a, b) { return num(a.addedTime) - num(b.addedTime); },
      'release-desc': function (a, b) {
        var ra = String(a.releaseDate || ''), rb = String(b.releaseDate || '');
        if (ra && rb && ra !== rb) return rb.localeCompare(ra);
        return num(b.addedTime) - num(a.addedTime);
      },
      'title-asc': function (a, b) { return nameOf(a).localeCompare(nameOf(b), 'zh'); },
      'title-desc': function (a, b) { return nameOf(b).localeCompare(nameOf(a), 'zh'); },
      'size-desc': function (a, b) { return num(b.fileSize) - num(a.fileSize); },
      'score-desc': function (a, b) { return num(b.score || b.rating) - num(a.score || a.rating); },
      'duration-desc': function (a, b) { return num(b.duration) - num(a.duration); },
    }[mode];
    if (!cmp) return arr;
    arr.sort(cmp);
    return arr;
  }

  global.FacetFilter = {
    init: initFacetFilter,
    apply: applyFilter,
    onViewChanged: onViewChanged,
    getState: function () { return { ...state }; }
  };
})(window);

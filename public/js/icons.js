/* ============================================================
   CinemaVault · icons.js —— v8 语义分件图标加载层
   ------------------------------------------------------------
   数据：../icons-v8.json（78 枚，全部带 p-* 语义分件）
   icon()：输出内联 SVG —— 只有内联才能吃到 icon-motion.css 的分件动效
   use() ：输出 <use href="#ic-*"> —— 纯静态场景，不参与分件动效
   加载：优先同步 XHR（本地服务，<5ms），失败退回 fetch；
         数据未到时 icon() 输出占位标记，到达后统一水合，不会留白。
   ============================================================ */
(function () {
  'use strict';

  var SELF = document.currentScript ? document.currentScript.src : '';
  var DATA_URL = SELF ? new URL('../icons-v8.json', SELF).href : 'icons-v8.json';
  var SPRITE_ID = 'ic-sprite';
  var ICONS = null;

  function svgOpen(name, size, cls) {
    var klass = 'ic ic-svg ic-' + name + (cls ? ' ' + cls : '');
    return '<svg class="' + klass + '" width="' + size + '" height="' + size +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true"';
  }

  function icon(name, size, cls) {
    size = size || 24;
    if (!ICONS || !ICONS[name]) {
      return svgOpen(name, size, cls) + ' data-ic-pending="' + name + '"></svg>';
    }
    return svgOpen(name, size, cls) + '>' + ICONS[name] + '</svg>';
  }

  function use(name, size, cls) {
    size = size || 24;
    return '<svg class="ic ic-' + name + (cls ? ' ' + cls : '') + '" width="' + size +
      '" height="' + size + '" aria-hidden="true"><use href="#ic-' + name + '"/></svg>';
  }

  function build() {
    if (!ICONS) return;
    var old = document.getElementById(SPRITE_ID);
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var parts = ['<svg id="' + SPRITE_ID + '" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">'];
    Object.keys(ICONS).forEach(function (n) {
      parts.push('<symbol id="ic-' + n + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-linecap="round" stroke-linejoin="round">' + ICONS[n] + '</symbol>');
    });
    parts.push('</svg>');
    var host = document.createElement('div');
    host.innerHTML = parts.join('');
    var svg = host.firstChild;
    var mount = function () { document.body.insertBefore(svg, document.body.firstChild); };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount);
  }

  function hydrate() {
    var nodes = document.querySelectorAll('[data-ic-pending]');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var name = node.getAttribute('data-ic-pending');
      if (ICONS && ICONS[name]) {
        node.innerHTML = ICONS[name];
        node.removeAttribute('data-ic-pending');
      }
    }
  }

  function ready() {
    build();
    scan(document.body || document);
    hydrate();
    window.MidnightIcons.names = Object.keys(ICONS);
    window.MidnightIcons.ready = true;
    observe();
    document.dispatchEvent(new CustomEvent('midnight-icons-ready'));
  }

  /* 把静态 <use> 图标就地换成内联：只有内联才能吃到 p-* 分件动效。
     顺带给它的可交互父级挂 .ic-trigger，复用 hover / click 规则。 */
  function inlineNode(svg) {
    if (!svg || svg.classList.contains('ic-svg')) return;
    var u = svg.querySelector('use');
    if (!u) return;
    var href = u.getAttribute('href') || u.getAttribute('xlink:href') || '';
    var name = href.replace(/^#ic-/, '');
    if (!ICONS[name]) return;
    /* 静态 <svg> 往往只写了 width/height，viewBox 在 <symbol> 上；
       内联后必须补回坐标系，否则 24 单位路径会按像素直接溢出。 */
    if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', '0 0 24 24');
    if (!svg.getAttribute('fill')) svg.setAttribute('fill', 'none');
    if (!svg.getAttribute('stroke')) svg.setAttribute('stroke', 'currentColor');
    svg.innerHTML = ICONS[name];
    svg.classList.add('ic-svg');
    var host = svg.parentElement;
    if (host && host.matches('button, a, label, [role="button"], .nav-item, .icon-button')) {
      host.classList.add('ic-trigger');
    }
  }

  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches && root.matches('svg.ic')) inlineNode(root);
    if (root.querySelectorAll) {
      var list = root.querySelectorAll('svg.ic');
      for (var i = 0; i < list.length; i++) inlineNode(list[i]);
    }
  }

  function observe() {
    if (!document.body || !window.MutationObserver) return;
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) scan(added[j]);
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  function loadSync() {
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', DATA_URL, false);
      xhr.send(null);
      if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 0) {
        var text = xhr.responseText;
        if (text && text.charAt(0) === '{') { ICONS = JSON.parse(text); return true; }
      }
    } catch (e) { /* 退回异步 */ }
    return false;
  }

  window.MidnightIcons = { icon: icon, use: use, names: [], build: build, ready: false };

  /* 点击态：给可交互父级加一次 is-clicked，复用 icon-motion.css 的点击爆发 */
  document.addEventListener('click', function (e) {
    var host = e.target && e.target.closest ? e.target.closest('.ic-trigger') : null;
    if (!host) return;
    host.classList.remove('is-clicked');
    void host.offsetWidth;
    host.classList.add('is-clicked');
    setTimeout(function () { host.classList.remove('is-clicked'); }, 620);
  }, true);

  if (loadSync()) {
    ready();
  } else {
    fetch(DATA_URL).then(function (r) { return r.json(); }).then(function (data) {
      ICONS = data;
      ready();
    }).catch(function () { /* 保持占位，不阻断页面 */ });
  }
})();

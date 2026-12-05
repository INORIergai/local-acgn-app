/* ============================================================
   CinemaVault · search-suggest.js —— 全站搜索框联想 / 热搜（D4.1）
   ------------------------------------------------------------
   后端：
     GET /api/online/suggest?q=&limit=  → { code, data:{ q, items:[{text,kind}] } }
     GET /api/online/hot?limit=         → { code, data:{ items:[{text,kind}] } }
   kind ∈ history（搜过）/ movie（本地片库）/ series（追番追剧）/ search / watching

   设计约束（沿用项目既有约定）：
     · 纯原生 DOM，不用 innerHTML 拼用户数据 → 全部 textContent（防 XSS）
     · 不抢 #searchInput 自己的 input 事件：只在捕获前读取值，
       回车/点击选中后派发一次 input 事件让既有 handleSearch 感知
     · 键盘：↑↓ 移动高亮、Enter 选中、Esc 收起；输入框聚焦时单键不外泄
     · 失焦 150ms 后才收起，避免点击选项时列表先消失
   ============================================================ */
(function () {
    'use strict';

    const DEBOUNCE_MS = 180;
    const MIN_Q = 1;          // 少于 1 字符不请求（空串走 hot）
    const MAX_ITEMS = 8;
    const BLUR_CLOSE_MS = 150;

    const KIND_LABEL = {
        history: '搜过',
        movie: '片库',
        series: '追番',
        search: '热搜',
        watching: '在看'
    };

    let input = null;
    let box = null;
    let list = null;
    let empty = null;
    let items = [];
    let active = -1;
    let timer = 0;
    let seq = 0;              // 请求序号，防止慢响应覆盖新输入
    let suppress = 0;         // choose() 派发的 input 事件不应用触发联想（否则选完又弹回来）

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function build() {
        const host = input.closest('.search-box') || input.parentElement;
        if (!host) return false;
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

        box = document.createElement('div');
        box.className = 'cv-ss-box';
        box.hidden = true;
        box.setAttribute('role', 'listbox');
        box.id = 'cvSearchSuggest';
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-controls', box.id);
        input.setAttribute('aria-expanded', 'false');

        empty = document.createElement('div');
        empty.className = 'cv-ss-head';
        empty.textContent = '热门搜索';
        box.appendChild(empty);

        list = document.createElement('ul');
        list.className = 'cv-ss-list';
        box.appendChild(list);

        host.appendChild(box);
        return true;
    }

    function render(rows, headText) {
        items = rows.slice(0, MAX_ITEMS);
        active = -1;
        empty.textContent = headText;
        empty.hidden = !headText;
        list.textContent = '';
        if (!items.length) {
            box.hidden = true;
            input.setAttribute('aria-expanded', 'false');
            return;
        }
        items.forEach((it, i) => {
            const li = document.createElement('li');
            li.className = 'cv-ss-item';
            li.setAttribute('role', 'option');
            li.dataset.i = String(i);

            const text = document.createElement('span');
            text.className = 'cv-ss-text';
            text.textContent = it.text;

            const tag = document.createElement('span');
            tag.className = 'cv-ss-tag cv-ss-tag-' + String(it.kind || 'movie');
            tag.textContent = KIND_LABEL[it.kind] || '';

            li.appendChild(text);
            li.appendChild(tag);
            // mousedown 而非 click：blur 会先于 click 触发，click 时列表已收起
            li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
            list.appendChild(li);
        });
        box.hidden = false;
        input.setAttribute('aria-expanded', 'true');
    }

    function close() {
        if (!box) return;
        box.hidden = true;
        active = -1;
        input.setAttribute('aria-expanded', 'false');
    }

    function highlight(next) {
        const nodes = list.querySelectorAll('.cv-ss-item');
        if (!nodes.length) return;
        if (active >= 0 && nodes[active]) nodes[active].classList.remove('is-active');
        active = (next + nodes.length) % nodes.length;
        nodes[active].classList.add('is-active');
        nodes[active].scrollIntoView({ block: 'nearest' });
    }

    function choose(i) {
        const it = items[i];
        if (!it) return;
        input.value = it.text;
        close();
        // 通知既有搜索逻辑（app.js handleSearch 监听 input）；
        // suppress 让本组件忽略这一次自己派发的事件，否则选完立刻又弹一次联想
        suppress++;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        suppress--;
        input.focus();
    }

    async function query(q) {
        const my = ++seq;
        const path = q ? '/api/online/suggest?q=' + encodeURIComponent(q) + '&limit=' + MAX_ITEMS
            : '/api/online/hot?limit=' + MAX_ITEMS;
        try {
            const r = await fetch(path);
            const j = await r.json();
            if (my !== seq) return;              // 已被更新的输入取代
            const rows = (j && j.code === 0 && j.data && j.data.items) || [];
            render(rows, q ? '' : '热门搜索');
        } catch (e) {
            if (my === seq) close();
        }
    }

    function schedule(q) {
        clearTimeout(timer);
        if (q.length < MIN_Q) { query(''); return; }   // 清空 → 回落到热搜
        timer = setTimeout(() => query(q), DEBOUNCE_MS);
    }

    function onKeydown(e) {
        if (!box || box.hidden) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); highlight(active + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
        else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
    }

    function init() {
        input = document.getElementById('searchInput');
        if (!input || input.dataset.cvSuggest === '1') return;
        if (!build()) return;
        input.dataset.cvSuggest = '1';

        input.addEventListener('input', () => {
            if (suppress > 0) return;
            schedule(input.value.trim());
        });
        input.addEventListener('keydown', onKeydown);
        input.addEventListener('focus', () => {
            // 聚焦即给建议：有词给联想，空词给热搜
            if (suppress > 0) return;
            if (box.hidden) schedule(input.value.trim());
        });
        input.addEventListener('blur', () => setTimeout(close, BLUR_CLOSE_MS));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

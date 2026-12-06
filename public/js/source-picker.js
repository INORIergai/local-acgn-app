/* ============================================================
   CinemaVault · source-picker.js —— 插件商店（在线源开关）
   ------------------------------------------------------------
   对齐 Kazumi 的「插件商店」：列出全部在线源规则，可搜索、按类型筛选、
   单个启停、全选/全不选、检查 Kazumi 规则更新。
   勾选状态落盘到 data/media-sources/prefs.json。
   入口：
     window.SourcePicker.open()            // 打开面板
     window.SourcePicker.bindButton(el)    // 把某个按钮绑成入口
   ============================================================ */
(function (global) {
    'use strict';

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    const TIER_LABEL = { 0: '主力', 1: '备用', 2: '扩展', 3: '更多', 4: '补充', 9: '其它' };
    const FACTORY_LABEL = {
        'kazumi': 'Kazumi 规则',
        'web-selector': '网页规则',
        'json-api': 'JSON 接口',
        'maccms': '苹果CMS',
        'rss': 'BT/RSS',
        'alist': 'AList 私有源',
        'bilibili': '哔哩哔哩',
    };

    let host = null;
    let cache = null;
    let health = {};          // id -> { ok, level, searchOk, cooling, permanent, fails, error }
    let healthLoading = false;
    let filterQ = '';
    let filterFac = '';
    let freshness = null;

    function ensureHost() {
        if (host && document.body.contains(host)) return host;
        host = document.createElement('div');
        host.id = 'sourcePickerHost';
        document.body.appendChild(host);
        return host;
    }

    function close() {
        if (host) host.innerHTML = '';
        document.removeEventListener('keydown', onKey, true);
    }

    function onKey(e) {
        if (e.key === 'Escape') close();
    }

    async function api(path, opts) {
        const o = Object.assign({ credentials: 'same-origin' }, opts || {});
        if (o.body && typeof o.body === 'string') {
            o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
        }
        const r = await fetch(path, o);
        return r.json();
    }

    /** 健康检测专用：L2 要真跑搜索，46+ 个源 8 并发可能几十秒，不能用默认超时 */
    async function apiLong(path, timeoutMs) {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), timeoutMs);
        try {
            const r = await fetch(path, { credentials: 'same-origin', signal: ctl.signal });
            return await r.json();
        } finally {
            clearTimeout(t);
        }
    }

    /** 健康徽标：区分「连通」「搜索可用」「已冷却」「已停用」四种真实状态 */
    function healthBadge(s) {
        const h = health[s.id];
        if (!h) return '<span class="sp-hp sp-hp-idle" title="尚未检测">·</span>';
        if (h.permanent) {
            return '<span class="sp-hp sp-hp-dead" title="连续失败已被停用：' + esc(h.reason || 'error')
                + '">已停用</span>';
        }
        if (h.cooling) {
            const left = h.coolingUntil ? Math.max(1, Math.round((h.coolingUntil - Date.now()) / 60000)) : 0;
            return '<span class="sp-hp sp-hp-cool" title="失败 ' + esc(h.fails) + ' 次，冷却中'
                + (left ? '（约 ' + left + ' 分钟后自动恢复）' : '') + '">冷却' + (left ? ' ' + left + 'm' : '') + '</span>';
        }
        if (h.level >= 2) {
            return h.searchOk
                ? '<span class="sp-hp sp-hp-ok" title="搜索实测可用（' + esc(h.searchCount) + ' 条）">搜索可用</span>'
                : '<span class="sp-hp sp-hp-warn" title="能连但搜索无结果：' + esc(h.error || '') + '">搜不到</span>';
        }
        return h.ok
            ? '<span class="sp-hp sp-hp-ok" title="连通正常（仅连通性检测）">连通</span>'
            : '<span class="sp-hp sp-hp-warn" title="' + esc(h.error || '连不上') + '">连不上</span>';
    }

    function rowHtml(s) {
        const tier = TIER_LABEL[s.tier] || ('T' + s.tier);
        const fac = FACTORY_LABEL[s.factory] || s.factory || '';
        const h = health[s.id];
        const needRecover = h && (h.cooling || h.permanent);
        return '<div class="sp-row" data-id="' + esc(s.id) + '">'
            + '<label class="sp-row-main">'
            + '<input type="checkbox" class="sp-check" data-id="' + esc(s.id) + '"' + (s.enabled ? ' checked' : '') + '>'
            + '<span class="sp-name">' + esc(s.name) + '</span>'
            + '<span class="sp-tag">' + esc(tier) + '</span>'
            + (fac ? '<span class="sp-fac">' + esc(fac) + '</span>' : '')
            + '<span class="sp-host">' + esc(s.host || '') + '</span>'
            + '</label>'
            + healthBadge(s)
            + (needRecover
                ? '<button class="sp-btn sp-recover" data-recover="' + esc(s.id) + '" title="清除失败记录，立即恢复参与搜索">恢复</button>'
                : '')
            + '</div>';
    }

    async function render() {
        const h = ensureHost();
        h.innerHTML = '<div class="sp-mask"><div class="sp-panel" role="dialog" aria-modal="true">'
            + '<div class="sp-head"><h3>🧩 插件商店</h3>'
            + '<div class="sp-actions"><button class="sp-btn" data-sp="refresh-rules" title="拉取 KazumiRules 官方规则仓库（与设置里的「更新 Kazumi 规则」是同一功能）">↻ 更新 Kazumi 规则</button>'
            + '<button class="sp-btn" id="spDeepCheck" data-sp="deep" title="用真实搜索词验证各源还能不能搜到结果（慢）。「源管理 → 重新探测」只测连通性，源显示正常却搜不到时用这个">🔍 深度检测</button>'
            + '<button class="sp-btn" data-sp="all">全选</button>'
            + '<button class="sp-btn" data-sp="none">全不选</button>'
            + '<button class="sp-close" data-sp="close">✕</button></div></div>'
            + '<div class="sp-toolbar"><input id="spSearch" type="search" placeholder="搜索源名称 / 域名 / 类型…" autocomplete="off">'
            + '<div class="sp-chips" id="spChips"></div></div>'
            + '<div class="sp-hint" id="spHint">勾选后，追番搜源 / 点集搜源只问你选中的源。关掉的源随时可再打开。</div>'
            + '<div class="sp-body" id="spBody"><div class="sp-empty">加载中…</div></div>'
            + '<div class="sp-foot"><span id="spCount"></span>'
            + '<button class="sp-btn sp-save" data-sp="reload">↻ 重新读取</button></div>'
            + '</div></div>';

        h.querySelector('[data-sp="close"]').onclick = close;
        h.querySelector('.sp-mask').addEventListener('click', (e) => {
            if (e.target.classList.contains('sp-mask')) close();
        });
        h.querySelector('[data-sp="all"]').onclick = () => toggleAll(true);
        h.querySelector('[data-sp="none"]').onclick = () => toggleAll(false);
        h.querySelector('[data-sp="reload"]').onclick = () => { cache = null; health = {}; render(); };
        const deepBtn = h.querySelector('#spDeepCheck');
        if (deepBtn) deepBtn.onclick = () => { if (!healthLoading) loadHealth(2); };
        const search = h.querySelector('#spSearch');
        if (search) {
            search.value = filterQ;
            search.addEventListener('input', () => {
                filterQ = search.value.trim().toLowerCase();
                paint();
            });
        }
        h.querySelector('#spChips').addEventListener('click', (e) => {
            const b = e.target.closest('[data-fac]');
            if (!b) return;
            filterFac = b.getAttribute('data-fac') || '';
            paint();
        });
        const ruleBtn = h.querySelector('[data-sp="refresh-rules"]');
        if (ruleBtn) {
            ruleBtn.onclick = async () => {
                const old = ruleBtn.textContent;
                ruleBtn.disabled = true;
                ruleBtn.textContent = '检查中…';
                try {
                    const r = await api('/api/media-source/refresh-kazumi', {
                        method: 'POST', body: JSON.stringify({}),
                    });
                    if (!r || r.code !== 0) throw new Error((r && r.msg) || '更新失败');
                    if (window.showNotification) window.showNotification('规则更新', r.msg || '已检查');
                    cache = null;
                    await render();
                } catch (e) {
                    if (window.showNotification) window.showNotification('规则更新失败', e.message);
                    ruleBtn.disabled = false;
                    ruleBtn.textContent = old;
                }
            };
        }
        document.addEventListener('keydown', onKey, true);

        try {
            const [r, fresh] = await Promise.all([
                api('/api/media-source/prefs'),
                api('/api/media-source/kazumi-freshness').catch(() => null),
            ]);
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '读取失败');
            cache = (r.data && r.data.sources) || [];
            freshness = (fresh && fresh.code === 0 && fresh.data) ? fresh.data : null;
            paint();
            loadHealth(1);          // 异步补健康状态，不阻塞首屏
        } catch (e) {
            const body = document.getElementById('spBody');
            if (body) body.innerHTML = '<div class="sp-empty">读取失败：' + esc(e.message) + '</div>';
        }
    }

    /** 拉健康状态。level=2 会真实跑一次搜索（按需触发，遵守限频）。 */
    async function loadHealth(level) {
        const btn = document.getElementById('spDeepCheck');
        healthLoading = true;
        if (btn) { btn.disabled = true; btn.textContent = level >= 2 ? '深度检测中…' : '检测中…'; }
        try {
            const deep = level >= 2;
            const r = await apiLong('/api/media-source/sources?status=1&level=' + (deep ? 2 : 1)
                + (deep ? '&force=1' : ''), deep ? 180000 : 60000);
            if (r && r.code === 0 && Array.isArray(r.data)) {
                const next = {};
                r.data.forEach((s) => {
                    const st = s.status || {};
                    next[s.id] = {
                        ok: !!st.ok,
                        level: st.level || 1,
                        searchOk: !!st.searchOk,
                        searchCount: st.searchCount || 0,
                        cooling: !!st.cooling,
                        coolingUntil: st.coolingUntil || 0,
                        permanent: !!st.permanent,
                        fails: st.fails || 0,
                        reason: st.reason || '',
                        error: st.error || ''
                    };
                });
                health = next;
                paint();
            }
        } catch (e) {
            if (window.showNotification) window.showNotification('源健康检测失败', e.message);
        } finally {
            healthLoading = false;
            const b2 = document.getElementById('spDeepCheck');
            if (b2) { b2.disabled = false; b2.textContent = '🔍 深度检测'; }
        }
    }

    async function recoverSource(id) {
        try {
            const r = await api('/api/media-source/health/clear', {
                method: 'POST', body: JSON.stringify(id ? { id } : { all: true }),
            });
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '恢复失败');
            if (window.showNotification) window.showNotification('已恢复', id ? '该源已重新参与搜索' : '全部源已恢复');
            await loadHealth(1);
        } catch (e) {
            if (window.showNotification) window.showNotification('恢复失败', e.message);
        }
    }

    function webList() {
        return (cache || []).filter((s) => s.kind === 'web');
    }

    function filteredList() {
        const list = webList().filter((s) => {
            if (filterFac && String(s.factory || '') !== filterFac) return false;
            if (!filterQ) return true;
            const hay = (String(s.name || '') + ' ' + String(s.host || '') + ' ' + String(s.factory || '') + ' ' + String(s.id || '')).toLowerCase();
            return hay.includes(filterQ);
        });
        list.sort((a, b) => (a.tier - b.tier) || String(a.name).localeCompare(String(b.name), 'zh'));
        return list;
    }

    function paintChips() {
        const box = document.getElementById('spChips');
        if (!box) return;
        const list = webList();
        const facs = [...new Set(list.map((s) => String(s.factory || '')))];
        const chip = (key, label, n) => '<button class="sp-chip' + (filterFac === key ? ' active' : '') + '" data-fac="' + esc(key) + '">'
            + esc(label) + ' <i>' + n + '</i></button>';
        box.innerHTML = chip('', '全部', list.length)
            + facs.map((f) => chip(f, FACTORY_LABEL[f] || f, list.filter((s) => String(s.factory || '') === f).length)).join('');
    }

    function paint() {
        paintChips();
        const body = document.getElementById('spBody');
        if (!body) return;
        const list = filteredList();
        if (!list.length) {
            body.innerHTML = '<div class="sp-empty">没有匹配的源。换个关键词或切回「全部」。</div>';
            updateCount();
            return;
        }
        body.innerHTML = list.map(rowHtml).join('');
        body.querySelectorAll('.sp-check').forEach((cb) => {
            cb.addEventListener('change', async () => {
                const id = cb.getAttribute('data-id');
                const enabled = cb.checked;
                const item = (cache || []).find((x) => x.id === id);
                if (item) item.enabled = enabled;
                updateCount();
                try {
                    const r = await api('/api/media-source/prefs', {
                        method: 'POST', body: JSON.stringify({ id, enabled }),
                    });
                    if (!r || r.code !== 0) throw new Error((r && r.msg) || '保存失败');
                } catch (e) {
                    cb.checked = !enabled;
                    if (item) item.enabled = !enabled;
                    updateCount();
                    if (window.showNotification) window.showNotification('保存失败', e.message);
                }
            });
        });
        body.querySelectorAll('[data-recover]').forEach((b) => {
            b.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                recoverSource(b.getAttribute('data-recover'));
            });
        });
        updateCount();
    }

    function updateCount() {
        const el = document.getElementById('spCount');
        if (!el) return;
        const list = webList();
        const on = list.filter((s) => s.enabled).length;
        el.textContent = '已启用 ' + on + ' / ' + list.length + ' 个在线源';
        const hint = document.getElementById('spHint');
        if (hint) {
            const fresh = freshness && freshness.ageDays != null
                ? ' · Kazumi 规则 ' + (freshness.ageDays < 1 ? '今天已更新' : freshness.ageDays + ' 天前更新')
                : '';
            hint.textContent = '勾选后，追番搜源 / 点集搜源只问你选中的源。关掉的源随时可再打开' + fresh + '。';
        }
    }

    async function toggleAll(on) {
        const list = webList();
        list.forEach((s) => { s.enabled = on; });
        paint();
        try {
            const disabled = list.filter((s) => !s.enabled).map((s) => s.id);
            const r = await api('/api/media-source/prefs', {
                method: 'POST', body: JSON.stringify({ disabled }),
            });
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '保存失败');
        } catch (e) {
            if (window.showNotification) window.showNotification('保存失败', e.message);
            cache = null; render();
        }
    }

    function bindButton(el) {
        if (!el) return;
        el.addEventListener('click', (e) => { e.preventDefault(); open(); });
    }

    function open() {
        filterQ = '';
        filterFac = '';
        render();
    }

    global.SourcePicker = { open, close, bindButton };

    /** 设置页按钮复用：手动触发一次 Kazumi 规则更新 */
    global.__cvRefreshKazumiRules = async function (btn) {
        const old = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
        try {
            const r = await api('/api/media-source/refresh-kazumi', {
                method: 'POST', body: JSON.stringify({}),
            });
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '更新失败');
            if (window.showNotification) window.showNotification('规则更新', r.msg || '已检查');
        } catch (e) {
            if (window.showNotification) window.showNotification('规则更新失败', e.message);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = old; }
        }
    };
})(window);

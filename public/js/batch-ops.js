/* ============================================================
 * v6.9.47 · 批量操作（桌面端多选 → 一键处理）
 * ============================================================
 * 背景：selectedMovies / batchToolbar 这套骨架早就有了，但
 *   ① toggleSelect() 只有移动端在调 —— 桌面端根本没有多选入口，
 *      点卡片永远是「打开详情」，批量栏永远不弹；
 *   ② 老的「⭐ 收藏 / ✓ 标记已看」是 **toggle 语义**：逐条调
 *      /favorite/:id，混合状态下会把已收藏的又取消掉，越批量越乱。
 *
 * 这个模块补上桌面端入口，并把动作换成「设为语义」的批量接口
 * POST /api/movie/batch（见 routes/movie.js 的 v6.9.47 段）。
 * 依赖 app.js 暴露的 window.selectedMovies（同一个 Set 实例）。
 */
(function () {
    'use strict';

    var CARD_SEL = '#movieGrid .movie-card[data-id], #movieGrid [data-mid]';
    var state = { mode: false, lastIndex: -1, busy: false, coverTimer: null, local: new Set() };

    var esc = function (s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    };
    var $ = function (sel, root) { return (root || document).querySelector(sel); };
    var $$ = function (sel, root) {
        return Array.prototype.slice.call((root || document).querySelectorAll(sel));
    };
    var isMobile = function () {
        return !!(window.matchMedia && window.matchMedia('(max-width: 820px)').matches);
    };

    function selected() {
        if (window.selectedMovies && typeof window.selectedMovies.add === 'function') return window.selectedMovies;
        return state.local;
    }
    function cardId(el) {
        if (!el) return 0;
        var raw = el.getAttribute('data-id') || el.getAttribute('data-mid');
        var n = parseInt(raw, 10);
        return n > 0 ? n : 0;
    }
    function cards() { return $$(CARD_SEL); }
    function notify(title, msg, level) {
        if (typeof window.showNotification === 'function') {
            window.showNotification(title, msg || '', 3200, level || 'info');
        }
    }

    /* ---------------- 选择态 ---------------- */
    function syncDom() {
        if (typeof window.updateBatchToolbar === 'function') {
            try { window.updateBatchToolbar(); } catch (e) { /* 忽略 */ }
        }
        var set = selected();
        cards().forEach(function (el) {
            var id = cardId(el);
            var on = !!(id && set.has(id));
            el.classList.toggle('selected', on);
            var box = el.querySelector('.cv-batch-check');
            if (box) {
                box.classList.toggle('is-on', on);
                box.setAttribute('aria-checked', on ? 'true' : 'false');
            }
        });
        var cnt = $('#batchCount');
        if (cnt) cnt.textContent = '已选 ' + set.size + ' 部';
        var bar = $('#batchToolbar');
        if (bar) bar.classList.toggle('show', set.size > 0 || state.mode);
        updateToggleButton();
    }

    function toggleOne(id) {
        if (!id) return;
        var set = selected();
        if (set.has(id)) set.delete(id); else set.add(id);
        syncDom();
    }
    function selectRange(from, to) {
        var list = cards();
        var set = selected();
        var a = Math.min(from, to), b = Math.max(from, to);
        for (var i = a; i <= b; i++) {
            var id = cardId(list[i]);
            if (id) set.add(id);
        }
        syncDom();
    }
    function selectAll() {
        var set = selected();
        cards().forEach(function (el) { var id = cardId(el); if (id) set.add(id); });
        syncDom();
    }
    function invert() {
        var set = selected();
        cards().forEach(function (el) {
            var id = cardId(el);
            if (!id) return;
            if (set.has(id)) set.delete(id); else set.add(id);
        });
        syncDom();
    }
    function clearAll() {
        if (typeof window.clearSelection === 'function') window.clearSelection();
        else selected().clear();
        syncDom();
    }

    /* ---------------- 模式 ---------------- */
    function enterMode() {
        state.mode = true;
        document.body.classList.add('cv-select-mode');
        injectChecks();
        syncDom();
    }
    function exitMode() {
        state.mode = false;
        document.body.classList.remove('cv-select-mode');
        clearAll();
    }
    function toggleMode() {
        if (isMobile()) return;   // 移动端有自己的一套（长按 + 托盘批量栏），别打架
        if (state.mode) exitMode(); else enterMode();
    }

    /* ---------------- 卡片勾选框 ---------------- */
    function injectChecks() {
        if (isMobile()) return;
        cards().forEach(function (el) {
            if (el.querySelector(':scope > .cv-batch-check')) return;
            var id = cardId(el);
            if (!id) return;
            var box = document.createElement('button');
            box.type = 'button';
            box.className = 'cv-batch-check';
            box.setAttribute('data-act', 'cv-batch-check');
            box.setAttribute('aria-checked', 'false');
            box.setAttribute('aria-label', '选中此条目');
            box.innerHTML = '<span class="cv-batch-check-mark"></span>';
            el.appendChild(box);
        });
    }

    /* ---------------- 工具栏入口 ---------------- */
    function updateToggleButton() {
        var btn = $('#cvBatchToggle');
        if (!btn) return;
        var visible = cards().length > 0 && !isMobile();
        btn.style.display = visible ? '' : 'none';
        btn.classList.toggle('active', state.mode);
        btn.innerHTML = state.mode ? '☑ 退出批量' : '☑ 批量';
    }
    function ensureToggleButton() {
        if (isMobile()) return;
        if ($('#cvBatchToggle')) return;
        var host = $('.toolbar-right');
        if (!host) return;
        var btn = document.createElement('button');
        btn.id = 'cvBatchToggle';
        btn.type = 'button';
        btn.className = 'btn btn-sm btn-secondary cv-batch-toggle';
        btn.title = '批量管理：点卡片左上角圆框勾选，或直接点卡片选中；Shift 连选、Ctrl+A 全选、Esc 退出';
        btn.textContent = '☑ 批量';
        btn.addEventListener('click', function () { toggleMode(); });
        host.appendChild(btn);
    }

    /* ---------------- 后端批量动作 ---------------- */
    function runBatch(action, extra) {
        var ids = Array.from(selected());
        if (!ids.length) {
            notify('还没选东西', '先点卡片左上角的圆框勾选，或用「全选本页」');
            return Promise.resolve(false);
        }
        if (state.busy) return Promise.resolve(false);
        state.busy = true;
        document.body.classList.add('cv-batch-busy');
        var body = Object.assign({ action: action, ids: ids }, extra || {});
        return fetch('/api/movie/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(function (r) { return r.json(); }).then(function (j) {
            if (!j || j.code !== 0) {
                notify('操作没成功', (j && j.msg) || '未知错误');
                return false;
            }
            notify('批量操作完成', j.msg || '');
            /* ★ 动作做完**不清空选择**：用户常常要连着做几件事
               （先标记已看、再收藏、再打标签）。清空了就得重新勾一遍。
               要清空按工具栏的「完成 / 取消」。移出是例外 —— 条目都没了。 */
            if (action === 'remove') clearAll();
            if (typeof window.refreshCurrentList === 'function') {
                try { window.refreshCurrentList(); } catch (e) { /* 忽略 */ }
            }
            if (typeof window.updateStats === 'function') {
                try { window.updateStats(); } catch (e) { /* 忽略 */ }
            }
            return true;
        }).catch(function (e) {
            notify('操作失败', e.message);
            return false;
        }).finally(function () {
            state.busy = false;
            document.body.classList.remove('cv-batch-busy');
        });
    }

    /* ---------------- 批量刮削封面（异步 + 进度） ---------------- */
    function setProgress(text) {
        var el = $('#cvBatchProgress');
        if (!el) {
            var bar = $('#batchToolbar');
            if (!bar) return;
            el = document.createElement('span');
            el.id = 'cvBatchProgress';
            el.className = 'batch-progress-text';
            bar.appendChild(el);
        }
        el.textContent = text || '';
        el.style.display = text ? '' : 'none';
    }

    function coverRepair() {
        var ids = Array.from(selected());
        if (!ids.length) {
            notify('还没选东西', '先勾选要刮封面的条目');
            return;
        }
        if (state.coverTimer) {
            notify('已经在刮了', '等当前这批跑完');
            return;
        }
        fetch('/api/movie/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'cover-repair', ids: ids, force: true })
        }).then(function (r) { return r.json(); }).then(function (j) {
            if (!j || j.code !== 0) { notify('没法开始', (j && j.msg) || '未知错误'); return; }
            notify('开始刮封面', j.msg || '');
            pollCover();
        }).catch(function (e) { notify('操作失败', e.message); });
    }

    function pollCover() {
        if (state.coverTimer) clearInterval(state.coverTimer);
        state.coverTimer = setInterval(function () {
            fetch('/api/movie/batch/cover-repair/status')
                .then(function (r) { return r.json(); })
                .then(function (j) {
                    var d = (j && j.data) || {};
                    setProgress(d.running
                        ? '刮封面 ' + (d.done || 0) + '/' + (d.total || 0)
                        : '');
                    if (!d.running) {
                        clearInterval(state.coverTimer);
                        state.coverTimer = null;
                        notify('刮封面完成', '成功 ' + (d.ok || 0) + ' · 失败 ' + (d.fail || 0));
                        if (typeof window.refreshCurrentList === 'function') {
                            try { window.refreshCurrentList(); } catch (e) { }
                        }
                    }
                })
                .catch(function () { /* 单次轮询失败不打断 */ });
        }, 1200);
    }

    /* ---------------- 轻量弹窗 ---------------- */
    function openDialog(opts) {
        closeDialog();
        var mask = document.createElement('div');
        mask.className = 'cv-batch-dialog-mask';
        var box = document.createElement('div');
        box.className = 'cv-batch-dialog';
        var html = '<div class="cbd-head"><span class="cbd-title">' + esc(opts.title || '') + '</span>' +
            '<button type="button" class="cbd-close" aria-label="关闭">×</button></div>' +
            '<div class="cbd-body">' + (opts.body || '') + '</div>' +
            '<div class="cbd-foot"></div>';
        box.innerHTML = html;
        mask.appendChild(box);
        document.body.appendChild(mask);
        var foot = box.querySelector('.cbd-foot');
        (opts.actions || []).forEach(function (a) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'btn btn-sm ' + (a.cls || 'btn-secondary');
            b.textContent = a.label;
            b.addEventListener('click', function () {
                if (a.onClick) { if (a.onClick(box) === false) return; }
                if (a.keepOpen) return;
                closeDialog();
            });
            foot.appendChild(b);
        });
        box.querySelector('.cbd-close').addEventListener('click', closeDialog);
        mask.addEventListener('click', function (e) { if (e.target === mask) closeDialog(); });
        if (opts.onOpen) opts.onOpen(box);
        return box;
    }
    function closeDialog() {
        var old = $('.cv-batch-dialog-mask');
        if (old) old.remove();
    }

    /* ---------------- 批量标签 ---------------- */
    function loadTags() {
        if (typeof api !== 'undefined' && api && typeof api.getTags === 'function') {
            return api.getTags().catch(function () { return []; });
        }
        return fetch('/api/tags').then(function (r) { return r.json(); })
            .then(function (j) { return (j && j.data) || []; })
            .catch(function () { return []; });
    }

    function openTagDialog() {
        var ids = Array.from(selected());
        if (!ids.length) { notify('还没选东西', '先勾选要打标签的条目'); return; }
        loadTags().then(function (tags) {
            var list = (tags || []).slice(0, 60).map(function (t) {
                return '<button type="button" class="cbd-tag" data-tag-id="' + esc(t.id) + '" data-tag-name="' + esc(t.name) + '">' +
                    esc(t.name) + '<span class="cbd-tag-n">' + esc(t.movieCount || 0) + '</span></button>';
            }).join('') || '<div class="cbd-empty">还没有任何标签</div>';
            var body = '<div class="cbd-tabs"><button type="button" class="cbd-tab is-on" data-tab="add">添加标签</button>' +
                '<button type="button" class="cbd-tab" data-tab="remove">移除标签</button></div>' +
                '<div class="cbd-panel" data-panel="add">' +
                '<input type="text" class="cbd-input" id="cbdTagInput" placeholder="输入新标签名，回车即可">' +
                '<div class="cbd-tags">' + list + '</div></div>' +
                '<div class="cbd-panel" data-panel="remove" hidden>' +
                '<div class="cbd-hint">点标签即可从选中的 ' + ids.length + ' 条里移除它</div>' +
                '<div class="cbd-tags">' + list + '</div></div>';

            var box = openDialog({
                title: '批量标签 · 已选 ' + ids.length + ' 条',
                body: body,
                actions: [{ label: '关闭', cls: 'btn-secondary' }],
                onOpen: function (b) {
                    b.querySelectorAll('.cbd-tab').forEach(function (t) {
                        t.addEventListener('click', function () {
                            b.querySelectorAll('.cbd-tab').forEach(function (x) { x.classList.remove('is-on'); });
                            t.classList.add('is-on');
                            b.querySelectorAll('.cbd-panel').forEach(function (p) {
                                p.hidden = p.getAttribute('data-panel') !== t.getAttribute('data-tab');
                            });
                        });
                    });
                    b.querySelectorAll('.cbd-tag').forEach(function (btn) {
                        btn.addEventListener('click', function () {
                            var panel = btn.closest('.cbd-panel');
                            var isRemove = panel && panel.getAttribute('data-panel') === 'remove';
                            var payload = isRemove
                                ? { action: 'tag-remove', tagId: Number(btn.getAttribute('data-tag-id')) }
                                : { action: 'tag-add', name: btn.getAttribute('data-tag-name') };
                            closeDialog();
                            runBatch(payload.action, isRemove ? { tagId: payload.tagId } : { name: payload.name });
                        });
                    });
                    var input = b.querySelector('#cbdTagInput');
                    if (input) {
                        input.addEventListener('keydown', function (e) {
                            if (e.key !== 'Enter') return;
                            var name = input.value.trim();
                            if (!name) return;
                            closeDialog();
                            runBatch('tag-add', { name: name });
                        });
                        setTimeout(function () { try { input.focus(); } catch (e) { } }, 50);
                    }
                }
            });
            return box;
        });
    }

    /* ---------------- 批量移出 ---------------- */
    function openRemoveDialog() {
        var ids = Array.from(selected());
        if (!ids.length) { notify('还没选东西', '先勾选要移出的条目'); return; }
        openDialog({
            title: '批量移出媒体库',
            body: '<div class="cbd-hint">即将从库中移出 <b>' + ids.length + '</b> 条。</div>' +
                '<ul class="cbd-list">' +
                '<li><b>只移出记录</b>：本地文件、封面缓存都保留 —— 推荐。</li>' +
                '<li><b>连本地文件一起删</b>：视频、NFO、同名封面都会从磁盘删除，不可恢复。</li>' +
                '</ul><div class="cbd-warn">⚠ 无论哪种方式，库里的进度、收藏、标签关联都会一并清除。</div>',
            actions: [
                {
                    label: '只移出记录（保留文件）', cls: 'btn',
                    onClick: function () { runBatch('remove', { deleteFiles: false }); }
                },
                {
                    label: '连文件一起删除', cls: 'btn-danger',
                    onClick: function () {
                        if (!window.confirm('真的要连本地文件一起删吗？这一步不可恢复。')) return false;
                        runBatch('remove', { deleteFiles: true });
                    }
                },
                { label: '取消', cls: 'btn-secondary' }
            ]
        });
    }

    /* ---------------- 事件绑定 ---------------- */
    document.addEventListener('click', function (e) {
        if (isMobile()) return;
        var box = e.target && e.target.closest ? e.target.closest('.cv-batch-check') : null;
        if (box) {
            var card = box.closest('.movie-card, [data-mid]');
            var id = card ? cardId(card) : 0;
            if (!id) return;
            e.preventDefault();
            e.stopPropagation();
            if (!state.mode) enterMode();
            /* Shift + 点勾选框 = 连选（和点卡片本体一致） */
            var list = cards();
            var idx = list.indexOf(card);
            if (e.shiftKey && state.lastIndex >= 0 && idx >= 0) {
                selectRange(state.lastIndex, idx);
            } else {
                toggleOne(id);
                state.lastIndex = idx;
            }
            return;
        }
        if (!state.mode) return;
        var c = e.target && e.target.closest ? e.target.closest(CARD_SEL) : null;
        if (!c) return;
        /* 批量模式下点卡片 = 切换选中（不再打开详情 / 不再进阅读器） */
        e.preventDefault();
        e.stopPropagation();
        var list = cards();
        var idx = list.indexOf(c);
        var cid = cardId(c);
        if (!cid) return;
        if (e.shiftKey && state.lastIndex >= 0 && idx >= 0) {
            selectRange(state.lastIndex, idx);
        } else {
            toggleOne(cid);
            state.lastIndex = idx;
        }
    }, true);

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && state.mode) {
            var dlg = $('.cv-batch-dialog-mask');
            if (dlg) { closeDialog(); return; }
            e.preventDefault();
            exitMode();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && state.mode) {
            var tag = (document.activeElement && document.activeElement.tagName) || '';
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            e.preventDefault();
            selectAll();
        }
    });

    /* 列表重渲染后补勾选框（卡片是整块替换的，勾选框会被冲掉） */
    function watchGrid() {
        var grid = document.getElementById('movieGrid');
        if (!grid || !window.MutationObserver) return;
        var mo = new MutationObserver(function () {
            if (!state.mode) return;
            injectChecks();
            syncDom();
        });
        mo.observe(grid, { childList: true, subtree: true });
    }

    function init() {
        ensureToggleButton();
        watchGrid();
        syncDom();
        /* 视图切换后工具栏按钮要跟着显隐 */
        setInterval(updateToggleButton, 1500);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.batchOps = {
        enterMode: enterMode,
        exitMode: exitMode,
        toggleMode: toggleMode,
        selectAll: selectAll,
        invert: invert,
        clear: clearAll,
        favorite: function () { return runBatch('favorite', { on: true }); },
        unfavorite: function () { return runBatch('favorite', { on: false }); },
        watched: function () { return runBatch('watched', { on: true }); },
        unwatched: function () { return runBatch('watched', { on: false }); },
        tag: openTagDialog,
        remove: openRemoveDialog,
        coverRepair: coverRepair
    };
})();

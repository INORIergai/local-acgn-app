// ================================================================
// home.js —— 首页（round33）
//   职责：按时间问候语、AI 对话框（接 /api/ai/chat）、ACG 热度榜渲染
//   挂到 window.Home，由 app.js 的 switchView('home') / switchView('acg-rank') 驱动。
// ================================================================

(function () {
    'use strict';

    const rankState = { source: 'acghub', cache: { acghub: null, fankuhub: null } };

    // ---------- 按时间问候 ----------
    function greeting() {
        const h = new Date().getHours();
        if (h < 6) return '夜深了';
        if (h < 9) return '早上好';
        if (h < 12) return '上午好';
        if (h < 14) return '中午好';
        if (h < 18) return '下午好';
        if (h < 23) return '晚上好';
        return '夜深了';
    }

    // ---------- 首页入口 ----------
    function showHome() {
        const v = document.getElementById('homeView');
        if (!v) return;
        v.classList.add('active');
        // round42：不写内联 display（内联会盖掉 CSS 的两栏 grid），交给 .active 规则
        v.style.display = '';

        // r137：「Live2D 形象」模式下把伴侣 stage 搬进左栏展示区（chat 模式无感知）
        if (typeof window.applyHomePaneMode === 'function') {
            try { window.applyHomePaneMode(); } catch (e) { }
        }

        // 若有未加载的问候，这里补一次（页面首次进入时调用）
        loadCuratedStage(false);
        renderRankPreview();
        loadCalendar(false);
    }

    function hideHome() {
        const v = document.getElementById('homeView');
        if (!v) return;
        v.classList.remove('active');
        v.style.display = 'none';
        // r137：stage 搬回 body 右下角，其它视图恢复常驻浮层
        if (typeof window.unmountHomePane === 'function') {
            try { window.unmountHomePane(); } catch (e) { }
        }
    }

    // ---------- AI 对话 ----------
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, c =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    /* r75：轻量 Markdown 渲染 —— AI 常回 **粗体** 和 | 表格 |，
       原样 innerHTML 会满屏星号竖线。必须在 esc() 之后跑，无 XSS 面。
       round190：补围栏代码块（```sql 等）。与 app.js 的同名实现保持同一口径：
       先把围栏整段摘成占位符，其余行内规则跑完再还原。 */
    function mdLite(s) {
        const codeBlocks = [];
        const src = String(s || '').replace(/```([\w+#.-]*)[ \t]*\r?\n?([\s\S]*?)```/g, (m, lang, code) => {
            const clean = String(code || '').replace(/\s+$/, '');
            const label = lang ? `<span class="md-pre-lang">${lang}</span>` : '';
            codeBlocks.push('<pre class="md-pre">' + label + '<code>' + clean + '</code></pre>');
            return '\u0000mdpre' + (codeBlocks.length - 1) + '\u0000';
        });
        let out = src
            .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\*\*/g, '')
            .replace(/`([^`\n]+)`/g, '<code class="md-code">$1</code>')
            .replace(/^\s*[-*_]{3,}\s*$/gm, '<hr class="md-hr">')
            .replace(/^\s*####\s+(.+)$/gm, '<div class="md-h4">$1</div>')
            .replace(/^\s*###\s+(.+)$/gm, '<div class="md-h3">$1</div>')
            .replace(/^\s*##\s+(.+)$/gm, '<div class="md-h2">$1</div>')
            .replace(/^\s*#\s+(.+)$/gm, '<div class="md-h1">$1</div>')
            .replace(/^\s*[-*•]\s+(.+)$/gm, '<div class="md-li"><span class="md-bullet">◆</span><span>$1</span></div>')
            .replace(/^\s*(\d+)\.\s+(.+)$/gm, '<div class="md-li md-oli"><span class="md-num">$1.</span><span>$2</span></div>')
            .replace(/^\s*\|(.+)\|\s*$/gm, (m, row) => {
                const cells = row.split('|').map(c => c.trim()).filter(c => c);
                if (!cells.length || cells.every(c => /^[-: ]*$/.test(c))) return '';
                return '<div class="md-tr">' + cells.map(c => '<span class="md-td">' + c + '</span>').join('<span class="md-sep">·</span>') + '</div>';
            })
            .replace(/(<\/div>|<hr class="md-hr">)\r?\n/g, '$1')
            .replace(/\n{3,}/g, '\n\n');
        return out.replace(/\u0000mdpre(\d+)\u0000/g, (m, i) => codeBlocks[Number(i)] || '');
    }

    function addMsg(role, text, opts) {
        const box = document.getElementById('homeChatMessages');
        if (!box) return;
        const empty = box.querySelector('.home-chat-empty');
        if (empty) empty.remove();

        const wrap = document.createElement('div');
        wrap.className = 'home-msg ' + role;
        const b = document.createElement('div');
        b.className = 'bubble' + (opts && opts.typing ? ' typing' : '');
        b.innerHTML = text;
        wrap.appendChild(b);
        box.appendChild(wrap);
        box.scrollTop = box.scrollHeight;
        return b;
    }

    /* r61：agent 任务分解步骤条 —— 后端循环里每执行一个工具就记一步，
       回复到达后先铺步骤再出最终报告，让「AI 干活」看得见。 */
    function addStepsBlock(steps) {
        if (!Array.isArray(steps) || !steps.length) return;
        const box = document.getElementById('homeChatMessages');
        if (!box) return;
        const empty = box.querySelector('.home-chat-empty');
        if (empty) empty.remove();
        const wrap = document.createElement('div');
        wrap.className = 'home-msg ai';
        if (window.renderAIStepsHtml) {
            wrap.innerHTML = window.renderAIStepsHtml(steps);
        } else {
            const el = document.createElement('div');
            el.className = 'ai-agent-steps';
            el.innerHTML =
                '<div class="ai-steps-title">🗂 任务分解 · ' + steps.length + ' 步</div>' +
                steps.map(s =>
                    '<div class="ai-step ' + (s.ok !== false ? 'ok' : 'fail') + '">' +
                    '<span class="ai-step-ic">' + (s.ok !== false ? '✅' : '❌') + '</span>' +
                    '<span class="ai-step-label">' + esc(s.label || s.tool || '执行操作') + '</span>' +
                    (s.summary ? '<span class="ai-step-sum">' + esc(s.summary) + '</span>' : '') +
                    '</div>').join('');
            wrap.appendChild(el);
        }
        box.appendChild(wrap);
        box.scrollTop = box.scrollHeight;
    }

    // 渲染沙箱高危审批卡片
    function addApprovalBlock(approval, origMsg) {
        if (!approval) return;
        const box = document.getElementById('homeChatMessages');
        if (!box) return;

        /* round135：新运行时给的是「单次调用」审批（有 approval.id）。
         * 老逻辑是「批准后把整条消息重发一次」，在新链路上不成立 ——
         * 那样清不掉挂起的等待，用户点了也白点，最后 180s 超时自动拒绝。
         * 这里分流：有 id 走新接口，没有 id 才回退老路径。 */
        if (approval.id && window.decideAgentApproval) {
            const cid = 'appr_' + Date.now();
            const wrap = document.createElement('div');
            wrap.className = 'home-msg ai';
            wrap.innerHTML = window.renderAIApprovalCardHtml(approval, cid);
            box.appendChild(wrap);
            box.scrollTop = box.scrollHeight;
            const card = document.getElementById(cid);
            if (!card) return;
            const done = (text, ok) => {
                const tip = document.createElement('div');
                tip.style.cssText = 'font-size:12px;padding:6px 0;color:' + (ok ? 'var(--gold-primary)' : 'var(--text-muted)') + ';';
                tip.textContent = text;
                card.querySelector('.aab-actions')?.replaceChildren(tip);
            };
            card.querySelector('.aab-btn-approve')?.addEventListener('click', async () => {
                done('✓ 已允许，正在执行…', true);
                const r = await window.decideAgentApproval(approval.id, true);
                done(r && r.code === 0 ? '✓ 已允许，执行中' : ('裁决失败：' + ((r && r.msg) || '网络异常')), r && r.code === 0);
            });
            card.querySelector('.aab-btn-reject')?.addEventListener('click', async () => {
                done('✕ 已拒绝，未做任何修改', false);
                await window.decideAgentApproval(approval.id, false);
            });
            return;
        }

        const cid = 'appr_' + Date.now();
        const wrap = document.createElement('div');
        wrap.className = 'home-msg ai';
        wrap.innerHTML = window.renderAIApprovalCardHtml(approval, cid);
        box.appendChild(wrap);
        box.scrollTop = box.scrollHeight;

        const card = document.getElementById(cid);
        if (!card) return;
        const approveBtn = card.querySelector('.aab-btn-approve');
        const rejectBtn = card.querySelector('.aab-btn-reject');
        if (approveBtn) {
            approveBtn.addEventListener('click', async () => {
                card.innerHTML = '<div style="font-size:12px;color:var(--gold-primary);">✓ 用户已批准，正在受控执行...</div>';
                try {
                    const res = await fetch('/api/ai/chat', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ message: origMsg, sessionId: 'main', userApproved: true })
                    });
                    const d = await res.json();
                    if (d.code === 0 && d.data) {
                        if (d.data.steps) addStepsBlock(d.data.steps);
                        if (d.data.reply) addMsg('ai', mdLite(esc(d.data.reply)));
                        if (window.executeAIUiActions) window.executeAIUiActions(d.data.uiActions);
                    }
                } catch(e) {
                    addMsg('ai', esc('执行失败: ' + e.message));
                }
            });
        }
        if (rejectBtn) {
            rejectBtn.addEventListener('click', () => {
                card.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">✕ 操作已取消，未做任何修改</div>';
            });
        }
    }


    async function sendHomeMessage() {
        const ta = document.getElementById('homeChatInput');
        const btn = document.getElementById('homeChatSend');
        const status = document.getElementById('homeChatStatus');
        const msg = (ta && ta.value.trim()) || '';
        if (!msg) return;

        addMsg('user', esc(msg));
        ta.value = '';
        ta.style.height = 'auto';
        btn.disabled = true;
        if (status) status.textContent = '';

        const typing = addMsg('ai', '正在思考…', { typing: true });
        if (window.CVCompanion) window.CVCompanion.aiEvent('thinking');

        let streamingBubble = null;
        let streamedText = '';
        let cardSeen = false;      // round140：本轮是否已经画过卡片，done 时不再重复
        if (window.resetAIPlayCardsSeen) window.resetAIPlayCardsSeen();   // 新的一轮，去重记忆清零
        const hist = Array.isArray(window.__aiHistory) ? window.__aiHistory : [];
        hist.push({ role: 'user', content: msg });
        window.__aiHistory = hist.slice(-12);

        const sid = (window.getAISessionId ? window.getAISessionId() : 'main');
        await window.fetchAIStream(msg, { sessionId: sid, history: hist.slice(-12) }, {
            onStart: () => {},
            onPhase: (ev) => {
                const el = document.querySelector('#homeChatMessages .typing');
                if (el) el.textContent = ev.text || '思考中…';
            },
            onApproval: (approval) => {
                addApprovalBlock(approval, msg);
            },
            onStep: (step) => {
                addStepsBlock([step]);
            },
            onStepPatch: () => { /* 首页只展示步骤名，不追状态 */ },
            onCards: (ev) => {
                /* round140：工具一跑完就画「可点击播放卡片」，用户立刻能点，
                   不必等模型把总结写完 —— 这正是「只给名字」诉求的正解。 */
                if (!ev || !Array.isArray(ev.cards) || !ev.cards.length) return;
                cardSeen = true;
                if (typing) { typing.remove(); }
                window.insertAIPlayCards(ev.cards, ev.kind || 'movie', {
                    container: document.getElementById('homeChatMessages')
                });
            },
            onRun: (ev) => {
                if (typing) typing.textContent = '正在思考…';
                window.__lastAgentRunId = ev.runId;
            },
            onAction: (act) => {
                if (window.executeAIUiActions) window.executeAIUiActions([act]);
            },
            onToken: (token) => {
                if (typing) { typing.remove(); }
                if (!streamingBubble) {
                    streamingBubble = addMsg('ai', '');
                }
                streamedText += token;
                streamingBubble.innerHTML = mdLite(esc(streamedText));
                const box = document.getElementById('homeChatMessages');
                if (box) box.scrollTop = box.scrollHeight;
            },
            onDone: (full) => {
                if (typing) typing.remove();
                const reply = full.content || streamedText || '（无内容）';
                if (!streamingBubble) {
                    streamingBubble = addMsg('ai', '');
                }
                const formatted = mdLite(esc(reply)).replace(/\[\[(\d+)\|([^\]]+)\]\]/g, (m, id, title) =>
                    `<span class="ai-movie-ref" data-movie-id="${id}" onclick="window.jumpToMovieFromAI && window.jumpToMovieFromAI(${id})">📎 ${title}</span>`);
                streamingBubble.innerHTML = formatted;
                /* round140：兜底补画。onCards 事件因网络分段/降级没收到时，
                   用 done 里的全量卡片补一次；已画过就不再叠一层。 */
                if (!cardSeen && Array.isArray(full.cards) && full.cards.length) {
                    cardSeen = true;
                    window.insertAIPlayCards(full.cards, 'movie', {
                        container: document.getElementById('homeChatMessages')
                    });
                }
                if (window.CVCompanion) window.CVCompanion.aiEvent('reply', reply);
                btn.disabled = false;
                if (ta) ta.focus();
                if (window.refreshHomeSessionList) window.refreshHomeSessionList();
            },
            onError: (err) => {
                if (typing) typing.remove();
                if (window.CVCompanion) window.CVCompanion.aiEvent('error');
                addMsg('ai', esc(shortErr('请求失败：' + err.message)));
                btn.disabled = false;
                if (ta) ta.focus();
            }
        });
    }

    /* 把又长又带 JSON 的报错压成一句话：截取 HTTP 状态后的人话，
       去掉转义残留，气泡里一两行能读完。 */
    function shortErr(s) {
        let t = String(s || '');
        t = t.replace(/&quot;/g, '"').replace(/\\n/g, ' ');
        const m = t.match(/HTTP \d+[:：]\s*([\s\S]+)/);
        if (m) {
            try {
                const j = JSON.parse(m[1]);
                t = (j.error && j.error.message) ? j.error.message : m[1];
            } catch (e2) { t = m[1]; }
        }
        t = t.split('\\n')[0].trim();
        return t.length > 120 ? t.slice(0, 120) + '…' : t;
    }

    // ---------- ACG 热度榜（round34 批次B：两排 + 应用内详情） ----------
    function fmtHeat(n) {
        if (n == null) return '';
        if (n >= 10000) return (n / 10000).toFixed(1) + '万';
        return String(n);
    }

    function coverProxy(u) {
        if (!u) return '';
        return '/api/acg/cover?u=' + encodeURIComponent(u);
    }

    // 榜单条目：不再 <a target=_blank> 跳浏览器 —— 全部走应用内详情弹窗。
    // round52：右侧再给一个「▶」直达聚合页（不必先开详情）。
    function rankItemHtml(it) {
        const heat = it.heat ? `<span class="rank-heat">🔥 ${fmtHeat(it.heat)}</span>` : '';
        const score = (it.score != null) ? `<span class="rank-score">${it.score.toFixed(1)}</span>` : '';
        const tags = (it.tags && it.tags.length)
            ? `<span class="rank-tags">${it.tags.slice(0, 3).map(t => `<span class="rank-tag">${esc(t)}</span>`).join('')}</span>`
            : '';
        const meta = (it.source === 'fankuhub' && it.voteCount)
            ? `<span>${fmtHeat(it.voteCount)} 人评</span>` : '';
        const payload = esc(JSON.stringify({ s: it.source, id: it.id || '', scope: it.scope || 'anime' }));
        // 与详情弹窗同一套口径（watchLabelFor），gal 走外链、不给直达按钮
        const w = watchLabelFor(it.scope || 'anime');
        const go = w.view === '_external' ? '' :
            `<button class="rank-go" data-goview="${esc(w.view)}" data-gotitle="${esc(it.title || '')}" title="${esc(w.label)}：直接进聚合页搜遍所有在线源" aria-label="${esc(w.label)}">▶</button>`;
        return `
        <div class="rank-item ${it.rank <= 3 ? 'top' + it.rank : ''}" onclick="window.Home.openAcgDetail('${payload}')" title="在应用内查看详情">
            <span class="rank-num">${it.rank}</span>
            ${it.cover ? `<img class="rank-cover" src="${coverProxy(it.cover)}" loading="lazy" alt="">` : ''}
            <span class="rank-body">
                <span class="rank-title">${esc(it.title)}</span>
                <span class="rank-meta">${tags}${meta}${heat}</span>
            </span>
            ${score}
            ${go}
        </div>`;
    }

    function renderRankList(items) {
        const box = document.getElementById('homeRankList');
        if (!box) return;
        if (!items || !items.length) {
            box.innerHTML = '<div class="rank-error">榜单数据加载失败</div>';
            return;
        }
        box.innerHTML = items.map(rankItemHtml).join('');
        bindCardGo(box);   // round52：榜单条目右侧「▶」直达聚合页
    }

    async function loadRank(source, force) {
        const box = document.getElementById('homeRankList');
        if (box) box.innerHTML = '<div class="rank-loading">正在加载热度榜…</div>';
        try {
            const res = await fetch('/api/acg/rank?source=' + source + (force ? '&force=1' : ''));
            const data = await res.json();
            if (data.code !== 0) {
                if (box) box.innerHTML = '<div class="rank-error">' + esc(data.msg || '加载失败') + '</div>';
                return;
            }
            const items = data.data.items || [];
            rankState.cache[source] = items;
            renderRankList(items);
        } catch (e) {
            if (box) box.innerHTML = '<div class="rank-error">网络错误</div>';
        }
    }

    function renderRankPreview() {
        const box = document.getElementById('homeRankList');
        if (!box) return;
        const items = rankState.cache[rankState.source];
        if (items) { renderRankList(items); return; }
        loadRank(rankState.source, false);
    }

    function switchRankSource(source) {
        rankState.source = source;
        document.querySelectorAll('.home-rank-tab[data-src]').forEach(t =>
            t.classList.toggle('active', t.dataset.src === source));
        renderRankPreview();
    }

    function refreshRank() {
        const btn = document.getElementById('homeRankRefresh');
        if (btn) btn.classList.add('spinning');
        const jobs = [loadRank(rankState.source, true)];
        if (rankState.lib !== undefined) jobs.push(loadLibRank(rankState.lib, true));
        Promise.all(jobs).finally(() => {
            if (btn) btn.classList.remove('spinning');
        });
    }

    // ---------- 第二排：本地片库热度（漫画/小说/AV/里番/影视/动漫 都有） ----------
    const LIB_LABEL = { all: '全部', jav: 'AV', anime: '里番', film: '影视', cartoon: '动漫', comic: '漫画', novel: '小说' };
    let libRankCache = {};

    async function loadLibRank(lib, force) {
        rankState.lib = lib;
        const box = document.getElementById('homeLibList');
        if (!box) return;
        // 只缓存「成功取到的数据」；未解锁 401 / 网络失败不缓存，解锁回首页时重拉
        if (!force && Array.isArray(libRankCache[lib]) && libRankCache[lib].length) {
            renderLibRank(libRankCache[lib]);
            return;
        }
        box.innerHTML = '<div class="rank-loading">正在加载片库热度…</div>';
        try {
            const t = lib === 'all' ? 'all' : lib;
            const res = await fetch(`/api/movie?sort=hot&filter=all&type=${t}&page=1&pageSize=10`);
            const data = await res.json();
            if (data.code !== 0) {
                box.innerHTML = '<div class="rank-error">' + esc(data.msg || '加载失败') + '</div>';
                return;                      // 不缓存失败结果
            }
            const items = (data.data || []).map((m, i) => ({
                id: m.id,
                rank: i + 1,
                title: m.title || m.fileName || ('#' + m.id),
                cover: m.posterFile ? '/api/movie/poster/' + m.posterFile : '',
                score: m.rating != null ? Number(m.rating) : null,
                heat: m.playCount || 0,
                type: m.type || lib,
            }));
            libRankCache[lib] = items;
            renderLibRank(items);
        } catch (e) {
            box.innerHTML = '<div class="rank-error">网络错误</div>';
        }
    }

    function renderLibRank(items) {
        const box = document.getElementById('homeLibList');
        if (!box) return;
        if (!items || !items.length) {
            box.innerHTML = '<div class="rank-error">这个库还没有内容</div>';
            return;
        }
        box.innerHTML = items.map(it => `
            <div class="rank-item ${it.rank <= 3 ? 'top' + it.rank : ''}" onclick="showMovieDetail(${it.id})" title="查看详情">
                <span class="rank-num">${it.rank}</span>
                ${it.cover ? `<img class="rank-cover" src="${esc(it.cover)}" loading="lazy" alt="" onerror="this.style.visibility='hidden'">` : ''}
                <span class="rank-body">
                    <span class="rank-title">${esc(it.title)}</span>
                    <span class="rank-meta"><span class="rank-tag">${LIB_LABEL[it.type] || ''}</span>${it.heat ? `<span>▶ ${fmtHeat(it.heat)} 次播放</span>` : ''}</span>
                </span>
                ${it.score ? `<span class="rank-score">${it.score.toFixed(1)}</span>` : ''}
            </div>`).join('');
    }

    function switchLibRank(lib) {
        rankState.lib = lib;
        document.querySelectorAll('.home-rank-tab[data-lib]').forEach(t =>
            t.classList.toggle('active', t.dataset.lib === lib));
        loadLibRank(lib, false);
    }

    // ---------- 榜单详情弹窗（应用内，绝不跳浏览器） ----------
    let acgDetailCache = {};
    let acgDetailSeq = 0;

    function openAcgDetail(payloadJson) {
        let p;
        try { p = JSON.parse(payloadJson); } catch (e) { return; }
        const dm = document.getElementById('acgDetailModal');
        const body = document.getElementById('acgDetailBody');
        if (!dm || !body) return;
        dm.classList.add('show');
        body.innerHTML = '<div class="rank-loading">正在加载详情…</div>';

        const seq = ++acgDetailSeq;
        const cacheKey = p.s + ':' + (p.id || '') + ':' + (p.b || '');
        const render = (d) => {
            if (seq !== acgDetailSeq) return;   // 连续点开时只渲染最后一次
            acgDetailCache[cacheKey] = d;
            renderAcgDetail(d);
        };

        if (acgDetailCache[cacheKey]) { render(acgDetailCache[cacheKey]); return; }

        // round46：条目带 bgmId（Bangumi 命中）时传给后端 → 详情优先走中文源
        fetch(`/api/acg/detail?source=${encodeURIComponent(p.s)}&id=${encodeURIComponent(p.id)}&scope=${encodeURIComponent(p.scope || '')}${p.b ? '&bgmId=' + encodeURIComponent(p.b) : ''}`)
            .then(r => r.json())
            .then(data => {
                if (data.code !== 0) {
                    body.innerHTML = '<div class="rank-error">' + esc(data.msg || '详情加载失败') + '</div>';
                    return;
                }
                render(data.data);
            })
            .catch(() => { body.innerHTML = '<div class="rank-error">网络错误</div>'; });
    }

    function watchLabelFor(scope) {
        if (scope === 'gal') return { label: '🌐 VNDB 页面', view: '_external' };
        if (scope === 'comic' || scope === 'manga') return { label: '📖 去阅读', view: 'watch-comic' };
        if (scope === 'novel' || scope === 'light-novel') return { label: '📖 去阅读', view: 'watch-novel' };   // round53：小说独立板块
        return { label: '▶️ 去观看', view: 'watch-anime' };
    }

    function renderAcgDetail(d) {
        const body = document.getElementById('acgDetailBody');
        if (!body) return;
        const alt = (d.titleAlt || []).map(t => `<div class="acg-d-alt">${esc(t)}</div>`).join('');
        const genres = (d.genres || []).map(g => `<span class="rank-tag">${esc(g)}</span>`).join('');
        const staff = (d.staff || []).length
            ? `<div class="acg-d-row"><span class="acg-d-k">制作人员</span><span>${esc(d.staff.join(' / '))}</span></div>` : '';
        const studios = (d.studios || []).length
            ? `<div class="acg-d-row"><span class="acg-d-k">制作公司</span><span>${esc(d.studios.join(' / '))}</span></div>` : '';
        const w = watchLabelFor(d.scope || (d.source === 'acghub' ? '' : 'anime'));
        // round46：中文源优先展示；gal 外链按钮按实际详情来源标注
        const srcName = d.source === 'fankuhub' ? '番库'
            : d.source === 'vndb' ? 'VNDB'
            : d.source === 'bgm' ? 'Bangumi'
            : d.source === 'cngal' ? 'CnGal'
            : d.source === 'anilist' ? 'AniList' : 'ACGHub';
        if (d.scope === 'gal') {
            w.label = d.source === 'cngal' ? '🌐 CnGal 页面'
                : d.source === 'bgm' ? '🌐 Bangumi 页面' : '🌐 VNDB 页面';
        }
        body.innerHTML = `
            <div class="acg-d-head">
                ${d.cover ? `<img class="acg-d-cover" src="${coverProxy(d.cover)}" alt="">` : ''}
                <div class="acg-d-info">
                    <div class="acg-d-src">${esc(srcName)}${d.source === 'acghub' && d.detailUrl ? ' · 榜单情报' : ''}</div>
                    <h3 class="acg-d-title">${esc(d.title)}</h3>
                    ${alt}
                    <div class="acg-d-badges">
                        ${d.score != null ? `<span class="acg-d-score">${d.score.toFixed(1)} 分</span>` : ''}
                        ${d.heat ? `<span class="acg-d-chip">🔥 ${fmtHeat(d.heat)}</span>` : ''}
                        ${d.voteCount ? `<span class="acg-d-chip">${fmtHeat(d.voteCount)} 人评</span>` : ''}
                        ${d.airDate ? `<span class="acg-d-chip">📅 ${esc(String(d.airDate).slice(0, 10))}</span>` : ''}
                        ${d.status ? `<span class="acg-d-chip">${esc(d.status)}</span>` : ''}
                    </div>
                    ${genres ? `<div class="acg-d-genres">${genres}</div>` : ''}
                    <div class="acg-d-actions">
                        <button class="btn acg-d-watch" id="acgDWatchBtn" data-view="${w.view}" data-title="${esc(d.title)}" data-url="${esc(d.detailUrl || '')}">${w.label}</button>
                        <button class="btn btn-secondary" id="acgDFavBtn" title="存进收藏夹，想看的动漫/漫画/小说/游戏分板块存放">⭐ 收藏</button>
                        <button class="btn btn-secondary" onclick="window.Home.closeAcgDetail()">关闭</button>
                    </div>
                </div>
            </div>
            ${d.synopsis ? `<div class="acg-d-synopsis">${esc(d.synopsis)}</div>` : '<div class="acg-d-synopsis acg-d-empty">暂无简介</div>'}
            ${studios}
            ${staff}
        `;
        const wb = body.querySelector('#acgDWatchBtn');
        if (wb) wb.addEventListener('click', () => {
            if (wb.dataset.view === '_external') {
                if (wb.dataset.url) window.open(wb.dataset.url, '_blank');
                closeAcgDetail();
                return;
            }
            if (typeof window.openWatchWithSearch === 'function') {
                window.openWatchWithSearch(wb.dataset.view, wb.dataset.title);
                closeAcgDetail();
            }
        });
        // round53：⭐ 收藏 —— 榜单条目进收藏夹（图文卡），点击时回跳聚合页按标题搜。
        // scope → 板块：动画→想看的动漫；manga/comic→漫画；novel→小说；gal→想玩的游戏。
        const fb = body.querySelector('#acgDFavBtn');
        if (fb) fb.addEventListener('click', () => {
            const scope = d.scope || (d.source === 'acghub' ? '' : 'anime');
            const board = scope === 'gal' ? 'game'
                : (scope === 'comic' || scope === 'manga') ? 'comic'
                : (scope === 'novel' || scope === 'light-novel') ? 'novel' : 'anime';
            if (typeof window.saveToFav !== 'function') { showNotification('收藏夹还没就绪'); return; }
            window.saveToFav({
                board,
                title: d.title || '',
                url: d.detailUrl || '',
                coverUrl: d.cover || '',
                source: srcName
            });
        });
    }

    function closeAcgDetail() {
        const dm = document.getElementById('acgDetailModal');
        if (dm) dm.classList.remove('show');
    }

    // ---------- ACG 榜单独立视图 ----------
    // round42：日/周/月/年切换（周=双源聚合；日/月/年=AniList 高清源）
    // v1.3 四类榜：cat=anime|manga|novel|gal；gal 用专属 tab（daily|rating|votes）
    let acgBoardPeriod = 'week';
    let acgBoardCat = 'anime';
    // round46：非动画类别的子口径（JS 动态渲染进 #acgSubGrid）
    const ACG_SUBTABS = {
        manga: [['heat', '人气榜'], ['score', '高分榜']],
        novel: [['heat', '人气榜'], ['score', '高分榜']],
        gal: [['daily', '每日推荐'], ['rating', '高分榜'], ['votes', '人气榜'], ['cngal', 'CnGal 精选']],
    };
    let acgSubTab = 'heat';

    function renderSubTabs() {
        const box = document.getElementById('acgSubGrid');
        if (!box) return;
        const tabs = ACG_SUBTABS[acgBoardCat] || [];
        box.innerHTML = tabs.map(([v, label]) =>
            `<button class="acg-period-tab${v === acgSubTab ? ' active' : ''}" data-sub="${v}">${label}</button>`).join('');
        box.querySelectorAll('.acg-period-tab[data-sub]').forEach(b =>
            b.addEventListener('click', () => window.Home.switchSubTab(b.dataset.sub)));
    }

    function syncBoardTabs() {
        document.querySelectorAll('.acg-cat-tab').forEach(t =>
            t.classList.toggle('active', t.dataset.cat === acgBoardCat));
        document.querySelectorAll('.acg-period-tab[data-period]').forEach(t =>
            t.classList.toggle('active', acgBoardCat === 'anime' && t.dataset.period === acgBoardPeriod));
        // round46：动画用周期格；漫画/小说/gal 用动态子口径格
        const isAnime = acgBoardCat === 'anime';
        const pg = document.getElementById('acgPeriodGrid');
        const sg = document.getElementById('acgSubGrid');
        if (pg) pg.style.display = isAnime ? '' : 'none';
        if (sg) {
            sg.style.display = isAnime ? 'none' : '';
            if (!isAnime) renderSubTabs();
        }
    }

    function showAcgBoard() {
        const v = document.getElementById('acgView');
        if (!v) return;
        v.classList.add('active');
        v.style.display = 'block';
        syncBoardTabs();
        loadAcgBoard();
    }

    function hideAcgBoard() {
        const v = document.getElementById('acgView');
        if (!v) return;
        v.classList.remove('active');
        v.style.display = 'none';
    }

    function switchAcgPeriod(period) {
        if (acgBoardCat === 'anime' && acgBoardPeriod === period) return;
        acgBoardPeriod = period;
        syncBoardTabs();
        loadAcgBoard();
    }

    function switchAcgCat(cat) {
        if (acgBoardCat === cat) return;
        acgBoardCat = cat;
        // 切口径时给每个类别一个合理的默认子口径
        if (cat === 'anime') acgBoardPeriod = acgBoardPeriod || 'week';
        else acgSubTab = cat === 'gal' ? 'daily' : 'heat';
        syncBoardTabs();
        loadAcgBoard();
    }

    function switchSubTab(tab) {
        if (acgSubTab === tab) return;
        acgSubTab = tab;
        syncBoardTabs();
        loadAcgBoard();
    }

    function acgCardHtml(it, srcLabel) {
        const payload = esc(JSON.stringify({ s: it.source, id: it.id || '', scope: it.scope || 'anime', b: it.bgmId || '' }));
        // round52：卡片上直接给「去观看 / 去阅读」，不必先开详情弹窗。
        // 口径与详情弹窗完全一致（同一个 watchLabelFor），gal 是外链不适用，不显示。
        const w = watchLabelFor(it.scope || 'anime');
        const goBtn = w.view === '_external' ? '' :
            `<button class="acg-card-go" data-goview="${esc(w.view)}" data-gotitle="${esc(it.title || '')}" title="直接进聚合页，一次搜遍所有在线源">${esc(w.label)}</button>`;
        return `
        <div class="acg-card" onclick="window.Home.openAcgDetail('${payload}')" title="在应用内查看详情">
            ${it.cover ? `<img class="acg-card-cover" src="${coverProxy(it.cover)}" loading="lazy" alt="">` : ''}
            <div class="acg-card-body">
                <div class="acg-card-title">${esc(it.title)}</div>
                <div class="acg-card-meta">
                    <span>${esc(srcLabel)} · ${it.rank}</span>
                    ${it.score != null ? `<span class="acg-card-score">${it.score.toFixed(1)}</span>` : ''}
                </div>
                ${goBtn}
            </div>
        </div>`;
    }

    /* 榜单直达：点卡片上的「去观看/去阅读」——
       ★必须用捕获阶段监听：卡片自己是行内 onclick（冒泡阶段才执行），
       若在冒泡阶段 stopPropagation，详情弹窗已经先打开了。
       用事件委托一次绑定，后面几处 innerHTML 重绘都自动生效。 */
    function bindCardGo(root) {
        if (!root || root.__cardGoBound) return;
        root.__cardGoBound = 1;
        root.addEventListener('click', (e) => {
            const b = e.target.closest('[data-gotitle]');
            if (!b) return;
            e.stopPropagation();
            e.preventDefault();
            const t = b.dataset.gotitle || '';
            if (!t) return;
            if (typeof window.openWatchWithSearch === 'function') {
                window.openWatchWithSearch(b.dataset.goview || 'watch-anime', t);
            }
        }, true);
    }

    async function loadAcgBoard() {
        const grid = document.getElementById('acgGrid');
        if (!grid) return;
        bindCardGo(grid);   // round52：卡片「去观看」直达（委托，重绘后仍生效）
        grid.innerHTML = '<div class="acg-empty">正在加载榜单…</div>';
        try {
            /* v1.3 四类榜：
             *   动画周榜 = fankuhub + acghub 双源合并（round33 原样）；
             *   动画日/月/年 = AniList；漫画/小说全部周期 = AniList（无双源周榜，周 tab 已隐藏）；
             *   galgame = VNDB 高分/人气榜 + 每日推荐（高分池按日期轮换） */
            if (acgBoardCat === 'gal' || acgBoardCat === 'manga' || acgBoardCat === 'novel') {
                if (acgBoardCat === 'gal') {
                    const isDaily = acgSubTab === 'daily';
                    const isCngal = acgSubTab === 'cngal';
                    const res = await fetch(isDaily ? '/api/acg/daily' : '/api/acg/rank?cat=gal&sort=' + (isCngal ? 'cngal' : acgSubTab));
                    const data = await res.json();
                    if (data.code !== 0) { grid.innerHTML = '<div class="acg-empty">' + esc(data.msg || '加载失败') + '</div>'; return; }
                    const items = (data.data && data.data.items) || [];
                    if (!items.length) { grid.innerHTML = '<div class="acg-empty">暂无榜单数据</div>'; return; }
                    /* 池子有 200 条（供每日推荐轮换），榜面与其他口径一致只展示 30 */
                    const shown = isDaily ? items : items.slice(0, 30);
                    const label = isDaily ? '每日推荐' : (isCngal ? 'CnGal 精选' : (acgSubTab === 'votes' ? '人气榜' : '高分榜'));
                    grid.innerHTML = shown.map(it => acgCardHtml(it, label)).join('');
                    return;
                }
                // 漫画/小说：人气/高分双口径（AniList POPULARITY 池 + Bangumi 中文名）
                const res = await fetch('/api/acg/rank?cat=' + acgBoardCat + '&sort=' + (acgSubTab === 'score' ? 'score' : 'heat'));
                const data = await res.json();
                if (data.code !== 0) { grid.innerHTML = '<div class="acg-empty">' + esc(data.msg || '加载失败') + '</div>'; return; }
                const items = (data.data && data.data.items) || [];
                if (!items.length) { grid.innerHTML = '<div class="acg-empty">暂无榜单数据</div>'; return; }
                grid.innerHTML = items.map(it => acgCardHtml(it, acgSubTab === 'score' ? '高分榜' : '人气榜')).join('');
                return;
            }
            if (acgBoardCat !== 'anime' || acgBoardPeriod !== 'week') {
                const catQ = acgBoardCat !== 'anime' ? '&cat=' + acgBoardCat : '';
                const res = await fetch('/api/acg/rank?source=anilist&period=' + acgBoardPeriod + catQ);
                const data = await res.json();
                if (data.code !== 0) { grid.innerHTML = '<div class="acg-empty">' + esc(data.msg || '加载失败') + '</div>'; return; }
                const items = (data.data && data.data.items) || [];
                if (!items.length) { grid.innerHTML = '<div class="acg-empty">暂无榜单数据</div>'; return; }
                grid.innerHTML = items.map(it => acgCardHtml(it, 'AniList')).join('');
                return;
            }
            const res = await fetch('/api/acg/rank?source=all');
            const data = await res.json();
            if (data.code !== 0) { grid.innerHTML = '<div class="acg-empty">加载失败</div>'; return; }
            const merged = [];
            if (data.data.fankuhub && data.data.fankuhub.items) merged.push(...data.data.fankuhub.items);
            if (data.data.acghub && data.data.acghub.items) merged.push(...data.data.acghub.items);
            if (!merged.length) { grid.innerHTML = '<div class="acg-empty">暂无榜单数据</div>'; return; }
            grid.innerHTML = merged.map(it =>
                acgCardHtml(it, it.source === 'fankuhub' ? '番库' : 'ACGHub')).join('');
        } catch (e) {
            grid.innerHTML = '<div class="acg-empty">网络错误</div>';
        }
    }

    // ---------- 本周放送（round36 P0-2） ----------
    const calState = { data: null, day: 0 };

    function calItemHtml(it, dayDate) {
        // airingAt 是 UTC 毫秒；展示层统一交给 AirCountdown（D4.2）换算成本地时区 + 倒计时。
        // Bangumi 备源 airingAt 为 null → 不渲染时间芯片。
        const ms = Number(it.airingAt) > 0 ? Number(it.airingAt) : 0;
        // 「今天」按放送日（days[i].date）判定，不靠 airingAt 反推：
        // cycanime 约四成条目 remarks 为空没有时间，且 25:35 这类深夜档会跨到次日。
        const today = isSameLocalDay(dayDate, new Date()) ? '1' : '0';
        return `
        <div class="cal-item" data-title="${esc(it.title)}" data-air-today="${today}" title="在应用内搜索并观看">
            ${it.cover ? `<img class="cal-cover" src="${coverProxy(it.cover)}" loading="lazy" alt="">` : '<div class="cal-cover cal-cover-empty">📺</div>'}
            <div class="cal-item-body">
                <div class="cal-item-title">${esc(it.title)}</div>
                <div class="cal-item-meta">
                    ${it.episode ? `<span class="cal-chip">第 ${it.episode} 集</span>` : ''}
                    ${it.totalEps ? `<span class="cal-chip">共 ${it.totalEps} 集</span>` : ''}
                    ${it.score ? `<span class="cal-chip cal-chip-time">★ ${it.score}</span>` : ''}
                    ${ms ? `<span class="cal-chip cal-chip-time" data-airing-at="${ms}"></span>` : ''}
                </div>
            </div>
        </div>`;
    }

    /** 'YYYY-MM-DD' 与本地今天是否同一天（不解析时间戳，直接比日期三元组） */
    function isSameLocalDay(dateStr, ref) {
        const parts = String(dateStr || '').split('-');
        if (parts.length !== 3) return false;
        return Number(parts[0]) === ref.getFullYear() &&
            Number(parts[1]) === ref.getMonth() + 1 &&
            Number(parts[2]) === ref.getDate();
    }

    function renderCalTabs() {
        const tabs = document.getElementById('homeCalTabs');
        if (!tabs || !calState.data) return;
        // days[0] 恒为「今天」（后端按服务端当天起算），补 is-today 让今日页签有视觉锚点
        tabs.innerHTML = calState.data.days.map((d, i) => `
            <button class="cal-tab ${i === calState.day ? 'active' : ''}${i === 0 ? ' is-today' : ''}" data-i="${i}">
                ${esc(d.label)}<span class="cal-tab-n">${d.items.length}</span>
            </button>`).join('');
        tabs.querySelectorAll('.cal-tab').forEach(b =>
            b.addEventListener('click', () => { calState.day = +b.dataset.i; renderCalTabs(); renderCalList(); }));
    }

    function renderCalList() {
        const box = document.getElementById('homeCalList');
        if (!box || !calState.data) return;
        const day = calState.data.days[calState.day] || {};
        const items = day.items || [];
        if (!items.length) {
            box.innerHTML = '<div class="rank-error">这一天没有排播</div>';
            if (window.AirCountdown) window.AirCountdown.stop();
            return;
        }
        box.innerHTML = items.map((it) => calItemHtml(it, day.date)).join('');
        // D4.2：本地时区倒计时 + 今日高亮。start() 自带 30s 刷新，切天/切页时自动重置。
        if (window.AirCountdown) window.AirCountdown.start(box);
        box.querySelectorAll('.cal-item').forEach(el =>
            el.addEventListener('click', () => {
                if (typeof window.openWatchWithSearch === 'function') {
                    window.openWatchWithSearch('watch-anime', el.dataset.title);
                }
            }));
    }

    async function loadCalendar(force) {
        const box = document.getElementById('homeCalList');
        if (!box || (calState.data && !force)) return;
        try {
            const res = await fetch(`/api/acg/calendar${force ? '?force=1' : ''}`);
            const data = await res.json();
            if (data.code !== 0) {
                box.innerHTML = '<div class="rank-error">放送时间表加载失败：' + esc(data.msg || '') + '</div>';
                return;
            }
            calState.data = data.data;
            calState.day = 0;
            const srcEl = document.getElementById('homeCalSource');
            if (srcEl) srcEl.textContent = data.data.source === 'cycanime' ? '· 次元城动画'
                : data.data.source === 'anilist'
                ? ('· AniList' + (data.data.zh ? ' + Bangumi中文名' : ''))
                : '· Bangumi';
            renderCalTabs();
            renderCalList();
        } catch (e) {
            box.innerHTML = '<div class="rank-error">网络错误</div>';
        }
    }

    // 绑定输入框事件（在 DOMContentLoaded 后由 app.js 调用 bindHome）
    /* v3.0-c：首页聊天框与 AI 抽屉共用同一永久会话 —— 进入首页时恢复最近几条，
       与 AI 抽屉里看到的上下文一致。只补空状态，不打断已在进行的对话。 */
    // ---------- V5 今夜主映 · 典藏放映台（round151） ----------
    const stageState = {
        items: [],
        activeIndex: 0,
        stats: { novel: 0, comic: 0, film: 0, total: 0 },
        loaded: false,
        loading: false
    };

    function cleanStageTitle(m) {
        const raw = (m && (m.title || m.fileName)) || '未命名藏品';
        return (typeof window.cvCleanTitle === 'function') ? window.cvCleanTitle(raw) : raw;
    }

    function stageTypeMeta(type) {
        if (type === 'novel') return { badge: '📖 典藏小说', cta: '📖 立即翻阅', isBook: true };
        if (type === 'comic') return { badge: '✒️ 典藏漫画', cta: '✒️ 立即翻阅', isBook: true };
        if (type === 'anime' || type === 'cartoon') return { badge: '📺 馆藏动画', cta: '▶ 立即放映', isBook: false };
        return { badge: '🎬 馆藏影片', cta: '▶ 立即放映', isBook: false };
    }

    function stageCoverUrl(m) {
        if (!m) return '';
        if (typeof window.getPosterUrl === 'function') {
            try {
                const u = window.getPosterUrl(m);
                if (u) return u;
            } catch (e) {}
        }
        if (m.posterFile) return '/api/movie/poster/' + m.posterFile;
        if (m.posterUrl) return m.posterUrl;
        return '';
    }

    function renderCuratedStage() {
        const host = document.getElementById('homeCuratedStage');
        if (!host) return;
        const items = stageState.items || [];
        const active = items[stageState.activeIndex] || items[0] || null;
        const st = stageState.stats || { novel: 0, comic: 0, film: 0, total: 0 };
        const books = Number((st.novel || 0) + (st.comic || 0));
        const totalText = Number(st.total || 0).toLocaleString();
        const booksText = books ? books.toLocaleString() : '—';
        const whMovies = document.getElementById('whHeroMovies');
        if (whMovies) whMovies.textContent = Math.max(0, Number(st.total || 0) - books).toLocaleString();
        const whBooks = document.getElementById('whHeroBooks');
        if (whBooks) whBooks.textContent = booksText;
        const whTotal = document.getElementById('whHeroTotal');
        if (whTotal) whTotal.textContent = totalText;
        ['wh', 'pp', 'nt', 'ik', 'am'].forEach((p) => {
            if (p === 'wh') return;
            const total = document.getElementById(p + 'HeroMovies');
            if (total) total.textContent = totalText;
            const book = document.getElementById(p + 'HeroBooks');
            if (book) book.textContent = booksText;
        });

        if (!active) {
            const loading = !!stageState.loading;
            host.innerHTML =
                '<div class="hcs-shell is-empty">' +
                    '<div class="hcs-sprocket" aria-hidden="true"></div>' +
                    '<div class="hcs-main">' +
                        '<div class="hcs-info">' +
                            '<div class="hcs-kicker-row">' +
                                '<span class="hcs-kicker">🎬 CURATED SCREENING · 今夜主映</span>' +
                                '<span class="hcs-greeting">' + esc(greeting()) + ' · 私人典藏放映室</span>' +
                            '</div>' +
                            '<h2 class="hcs-title">' + (loading ? '正在从馆藏中挑出今夜主映…' : '今夜主映台暂时空着') + '</h2>' +
                            '<p class="hcs-reason">' + (loading
                                ? '连接私人媒体库与阅读档案，稍候片刻即可开映。'
                                : '当前隐私口径下没有可主映的藏品。去「全部内容」挑一部，或直接随机来一部。') + '</p>' +
                            (loading ? '' :
                                '<div class="hcs-actions">' +
                                    '<button type="button" class="hcs-btn hcs-btn-primary" data-stage-nav="movies-adult">🗂 全部内容</button>' +
                                    '<button type="button" class="hcs-btn hcs-btn-secondary" data-stage-nav="random-adult">🎲 随机一部</button>' +
                                '</div>') +
                        '</div>' +
                    '</div>' +
                '</div>';
            return;
        }

        const title = cleanStageTitle(active);
        const tm = stageTypeMeta(active.type);
        const cover = stageCoverUrl(active);
        const sub = (typeof window.cvExtractBookSubLabel === 'function' && tm.isBook)
            ? window.cvExtractBookSubLabel(active)
            : (active.code || (active.releaseDate ? String(active.releaseDate).slice(0, 10) : '') || '馆藏精选');
        const score = Number(active.rating || 0) > 0 ? Number(active.rating).toFixed(1) : '';
        const reason = active.aiReason || '馆长私享推荐 · 从你的私人典藏库中甄选';
        const firstChar = (title.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').charAt(0) || '藏').toUpperCase();
        const bgStyle = cover ? 'style="--stage-bg:url(\'' + esc(cover) + '\')"' : '';

        const reelHtml = items.slice(0, 6).map((it, idx) => {
            const cUrl = stageCoverUrl(it);
            const tClean = cleanStageTitle(it);
            const isAct = idx === stageState.activeIndex;
            const ch = (tClean.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').charAt(0) || '藏').toUpperCase();
            return '<button type="button" class="hcs-reel-item' + (isAct ? ' active' : '') + '" data-stage-idx="' + idx + '" title="' + esc(tClean) + '">' +
                (cUrl
                    ? '<img src="' + esc(cUrl) + '" alt="' + esc(tClean) + '" loading="lazy" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\'">' +
                      '<span class="hcs-reel-fallback" style="display:none">' + esc(ch) + '</span>'
                    : '<span class="hcs-reel-fallback">' + esc(ch) + '</span>') +
                '<span class="hcs-reel-idx">' + String(idx + 1).padStart(2, '0') + '</span>' +
            '</button>';
        }).join('');

        host.innerHTML =
            '<div class="hcs-shell" ' + bgStyle + '>' +
                '<div class="hcs-ambient" aria-hidden="true"></div>' +
                '<div class="hcs-sprocket" aria-hidden="true"></div>' +
                '<div class="hcs-body">' +
                    '<div class="hcs-main">' +
                        '<div class="hcs-cover-stage ' + (tm.isBook ? 'is-book' : 'is-film') + '" data-stage-detail="' + active.id + '" title="点击查看藏品档案">' +
                            (cover
                                ? '<img class="hcs-cover-img" src="' + esc(cover) + '" alt="' + esc(title) + '" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\'">' +
                                  '<div class="hcs-cover-typo" style="display:none"><span class="hcs-typo-seal">' + esc(firstChar) + '</span><span class="hcs-typo-name">' + esc(title) + '</span></div>'
                                : '<div class="hcs-cover-typo"><span class="hcs-typo-seal">' + esc(firstChar) + '</span><span class="hcs-typo-name">' + esc(title) + '</span></div>') +
                            '<span class="hcs-spine-sheen" aria-hidden="true"></span>' +
                        '</div>' +
                        '<div class="hcs-info">' +
                            '<div class="hcs-kicker-row">' +
                                '<span class="hcs-kicker">' + (window.uiIcon ? window.uiIcon('film', 13) : '') + ' TONIGHT\'S FEATURE · 今夜主映</span>' +
                                '<span class="hcs-greeting">' + esc(greeting()) + ' · 典藏放映室</span>' +
                                '<span class="hcs-ticket-no">ARCHIVE #' + String(active.id || 1).padStart(4, '0') + '</span>' +
                            '</div>' +
                            '<h2 class="hcs-title" title="' + esc(title) + '">' + esc(title) + '</h2>' +
                            '<div class="hcs-badges">' +
                                '<span class="hcs-badge is-type">' + tm.badge + '</span>' +
                                (sub ? '<span class="hcs-badge">' + esc(sub) + '</span>' : '') +
                                (score ? '<span class="hcs-badge is-score">★ ' + esc(score) + '</span>' : '') +
                                (active.playCount > 0 ? '<span class="hcs-badge">已阅 ' + active.playCount + ' 次</span>' : '<span class="hcs-badge">待启封典藏</span>') +
                            '</div>' +
                            '<p class="hcs-reason">✦ ' + esc(reason) + '</p>' +
                            '<div class="hcs-actions">' +
                                '<button type="button" class="hcs-btn hcs-btn-primary" data-stage-open="' + active.id + '" data-stage-type="' + esc(active.type || '') + '">' + tm.cta + '</button>' +
                                '<button type="button" class="hcs-btn hcs-btn-secondary" data-stage-detail="' + active.id + '">' + (window.uiIcon ? window.uiIcon('folder', 14) : '') + ' 藏品档案</button>' +
                                '<button type="button" class="hcs-btn hcs-btn-ghost" data-stage-next="1" title="切换下一部主映藏品">' + (window.uiIcon ? window.uiIcon('shuffle', 14) : '') + ' 换一部</button>' +
                                '<button type="button" class="hcs-btn hcs-btn-ghost" data-stage-ask="' + esc(title) + '" title="让 AI 策展人介绍这部作品">' + (window.uiIcon ? window.uiIcon('chat', 14) : '') + ' AI 导读</button>' +
                            '</div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="hcs-side">' +
                        '<div class="hcs-pulse-head">' +
                            '<span class="hcs-side-label">ARCHIVE PULSE · 馆藏脉搏</span>' +
                            '<button type="button" class="hcs-side-link" data-stage-nav="guess">进入挑片台 →</button>' +
                        '</div>' +
                        '<div class="hcs-pulse-grid">' +
                            '<button type="button" class="hcs-pulse-card" data-stage-nav="novel"><span class="hcs-pulse-num">' + Number(st.novel || 0).toLocaleString() + '</span><span class="hcs-pulse-name">' + (window.uiIcon ? window.uiIcon('book', 12) : '') + ' 典藏小说</span></button>' +
                            '<button type="button" class="hcs-pulse-card" data-stage-nav="comic"><span class="hcs-pulse-num">' + Number(st.comic || 0).toLocaleString() + '</span><span class="hcs-pulse-name">' + (window.uiIcon ? window.uiIcon('comic', 12) : '') + ' 典藏漫画</span></button>' +
                            '<button type="button" class="hcs-pulse-card" data-stage-nav="film"><span class="hcs-pulse-num">' + Number(st.film || 0).toLocaleString() + '</span><span class="hcs-pulse-name">' + (window.uiIcon ? window.uiIcon('film', 12) : '') + ' 馆藏影视</span></button>' +
                            '<button type="button" class="hcs-pulse-card" data-stage-nav="guess"><span class="hcs-pulse-num">' + Number(st.total || 0).toLocaleString() + '</span><span class="hcs-pulse-name">' + (window.uiIcon ? window.uiIcon('layers', 12) : '') + ' 全馆总计</span></button>' +
                        '</div>' +
                        '<div class="hcs-reel-head">' +
                            '<span class="hcs-side-label">CURATED REEL · 今夜候选胶片</span>' +
                            '<span class="hcs-reel-pos">' + (stageState.activeIndex + 1) + ' / ' + Math.min(items.length, 6) + '</span>' +
                        '</div>' +
                        '<div class="hcs-reel-strip">' + reelHtml + '</div>' +
                    '</div>' +
                '</div>' +
            '</div>';
    }

    async function loadCuratedStage(force) {
        const host = document.getElementById('homeCuratedStage');
        if (!host) return;
        if (stageState.loading) return;
        if (stageState.loaded && !force && stageState.items.length) {
            renderCuratedStage();
            return;
        }
        stageState.loading = true;
        if (!stageState.items.length) renderCuratedStage();
        try {
            const [guessRes, totRes, novRes, comRes, filmRes] = await Promise.all([
                fetch('/api/recommend/guess?count=8' +
                    ((typeof isAdultNavHidden === 'function' && isAdultNavHidden()) ? '&privacy=exclude' : ''))
                    .then(r => r.json()).catch(() => null),
                fetch('/api/stats/overview').then(r => r.json()).catch(() => null),
                fetch('/api/stats/overview?type=novel').then(r => r.json()).catch(() => null),
                fetch('/api/stats/overview?type=comic').then(r => r.json()).catch(() => null),
                fetch('/api/stats/overview?type=film').then(r => r.json()).catch(() => null)
            ]);
            if (guessRes && guessRes.code === 0 && Array.isArray(guessRes.data) && guessRes.data.length) {
                const list = guessRes.data.slice().sort((a, b) => {
                    const ca = (a.posterFile || a.posterUrl) ? 1 : 0;
                    const cb = (b.posterFile || b.posterUrl) ? 1 : 0;
                    return cb - ca;
                });
                stageState.items = list;
                stageState.activeIndex = 0;
                stageState.loaded = true;
            }
            stageState.stats = {
                total: (totRes && totRes.data && totRes.data.totalMovies) || 0,
                novel: (novRes && novRes.data && novRes.data.totalMovies) || 0,
                comic: (comRes && comRes.data && comRes.data.totalMovies) || 0,
                film: (filmRes && filmRes.data && filmRes.data.totalMovies) || 0
            };
        } catch (e) {}
        stageState.loading = false;
        renderCuratedStage();
    }

    /* cut-the-curve §5：Rack-Focus Blur-Cut（单反拉焦切镜）
       出画保持 100% 不透明，110ms 拉焦至峰值 blur(9px) scale(1.035)，在峰值帧换片，
       再以 expo.out (cubic-bezier(0.16,1,0.3,1)) 收焦落定 + §6 Waterfall Entry 错峰入场 */
    let stageSwapTimer = 0;
    function rackFocusStageSwap(mutateFn) {
        const host = document.getElementById('homeCuratedStage');
        const main = host && host.querySelector('.hcs-main');
        if (!main || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
            mutateFn();
            return;
        }
        if (stageSwapTimer) { clearTimeout(stageSwapTimer); stageSwapTimer = 0; }
        main.classList.remove('is-rack-in');
        main.classList.add('is-rack-out');
        stageSwapTimer = setTimeout(() => {
            stageSwapTimer = 0;
            mutateFn();
            const nextMain = host.querySelector('.hcs-main');
            if (nextMain) {
                nextMain.classList.add('is-rack-in');
                setTimeout(() => { nextMain.classList.remove('is-rack-in'); }, 340);
            }
        }, 110);
    }

    function bindCuratedStageEvents() {
        const host = document.getElementById('homeCuratedStage');
        if (!host || host.__stageBound) return;
        host.__stageBound = true;
        host.addEventListener('click', (e) => {
            const openBtn = e.target.closest('[data-stage-open]');
            if (openBtn) {
                const id = parseInt(openBtn.getAttribute('data-stage-open'), 10);
                const t = openBtn.getAttribute('data-stage-type') || '';
                if (!id) return;
                if (t === 'novel' && typeof window.openNovelReader === 'function') {
                    window.openNovelReader(id);
                } else if (t === 'comic' && typeof window.openComicReader === 'function') {
                    window.openComicReader(id);
                } else if ((t === 'film' || t === 'jav' || t === 'anime' || t === 'cartoon') && typeof window.playMovieInline === 'function') {
                    window.playMovieInline(id);
                } else if (typeof window.showMovieDetail === 'function') {
                    window.showMovieDetail(id);
                }
                return;
            }
            const detailBtn = e.target.closest('[data-stage-detail]');
            if (detailBtn) {
                const id = parseInt(detailBtn.getAttribute('data-stage-detail'), 10);
                if (id && typeof window.showMovieDetail === 'function') window.showMovieDetail(id);
                return;
            }
            const nextBtn = e.target.closest('[data-stage-next]');
            if (nextBtn) {
                const max = Math.min(stageState.items.length, 6);
                if (max > 1 && stageState.activeIndex + 1 < max) {
                    rackFocusStageSwap(() => {
                        stageState.activeIndex += 1;
                        renderCuratedStage();
                    });
                } else {
                    rackFocusStageSwap(() => {
                        loadCuratedStage(true);
                    });
                }
                return;
            }
            const askBtn = e.target.closest('[data-stage-ask]');
            if (askBtn) {
                const title = askBtn.getAttribute('data-stage-ask') || '';
                if (title) askPreset('请帮我导读并评析馆藏作品《' + title + '》的看点、风格与适合阅读/观看的心情');
                return;
            }
            const idxBtn = e.target.closest('[data-stage-idx]');
            if (idxBtn) {
                const idx = parseInt(idxBtn.getAttribute('data-stage-idx'), 10);
                if (Number.isFinite(idx) && stageState.items[idx] && idx !== stageState.activeIndex) {
                    rackFocusStageSwap(() => {
                        stageState.activeIndex = idx;
                        renderCuratedStage();
                    });
                }
                return;
            }
            const navBtn = e.target.closest('[data-stage-nav]');
            if (navBtn) {
                const v = navBtn.getAttribute('data-stage-nav');
                if (v && typeof window.switchView === 'function') window.switchView(v);
            }
        });
    }

    function askPreset(promptText) {
        const ta = document.getElementById('homeChatInput');
        if (!ta || !promptText) return;
        ta.value = promptText;
        ta.focus();
        sendHomeMessage();
    }

    let homeChatRestoredFor = null;
    async function restoreHomeChat(force) {
        const sid = (window.getAISessionId ? window.getAISessionId() : 'main');
        if (!force && homeChatRestoredFor === sid) return;
        homeChatRestoredFor = sid;
        try {
            const r = await (await fetch('/api/ai/history?sessionId=' + encodeURIComponent(sid) + '&limit=20')).json();
            if (r.code !== 0) return;
            const msgs = r.data.messages || [];
            const box = document.getElementById('homeChatMessages');
            if (!box) return;
            box.innerHTML = '';
            if (!msgs.length) {
                box.innerHTML = '<div class="home-chat-empty">👋 你好，我是你的影库 AI 助手<br><span class="hc-sub">可以问我：推荐几部好看的、找有 XX 标签的影片、翻译片名…</span></div>';
                return;
            }
            for (const m of msgs) {
                const rawEsc = esc(m.content || '');
                const rendered = (m.role === 'assistant' ? mdLite(rawEsc) : rawEsc)
                    .replace(/\[\[(\d+)\|([^\]]+)\]\]/g, (mm, id, title) =>
                    `<span class="ai-movie-ref" data-movie-id="${id}" onclick="window.jumpToMovieFromAI && window.jumpToMovieFromAI(${id})">📎 ${esc(title)}</span>`);
                addMsg(m.role === 'assistant' ? 'ai' : 'user', rendered);
            }
        } catch (e) { /* 记忆引擎未就绪时保持空态 */ }
    }

    /* 与右侧 AI 工作台共用 aiMemory 会话：任一端发完消息或切会话后，
     * 另一端从服务端同一份记录重绘，保证两边永远看到同一段对话。 */
    window.Home = window.Home || {};
    window.Home.syncFromSession = async function (sid) {
        if (window.setAISessionId) window.setAISessionId(sid);
        homeChatRestoredFor = null;
        await restoreHomeChat(true);
        await refreshHomeSessionList();
    };
    window.Home.refreshSessions = function () { return refreshHomeSessionList(); };

    async function refreshHomeSessionList() {
        const sel = document.getElementById('homeSessionSelect');
        if (!sel) return;
        try {
            const r = await (await fetch('/api/ai/sessions?archived=0')).json();
            if (r.code !== 0) return;
            const list = r.data || [];
            const cur = window.getAISessionId ? window.getAISessionId() : 'main';
            sel.innerHTML = list.map(s =>
                '<option value="' + esc(s.id) + '">' + esc(s.title || '新对话') + '</option>').join('');
            if (!list.some(s => s.id === cur)) {
                sel.insertAdjacentHTML('afterbegin', '<option value="' + esc(cur) + '">默认对话</option>');
            }
            sel.value = cur;
            syncHomeSessionBtn();
        } catch (e) { /* 会话服务未就绪时保持默认项 */ }
    }
    window.refreshHomeSessionList = refreshHomeSessionList;

    function syncHomeSessionBtn() {
        const sel = document.getElementById('homeSessionSelect');
        const btn = document.getElementById('homeSessionBtn');
        if (!sel || !btn) return;
        const cur = sel.options[sel.selectedIndex];
        btn.textContent = cur ? cur.textContent : '默认对话';
    }

    function bindHome() {
        bindCuratedStageEvents();
        loadCuratedStage(false);
        const ta = document.getElementById('homeChatInput');
        const btn = document.getElementById('homeChatSend');
        if (ta) {
            ta.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendHomeMessage(); }
            });
            ta.addEventListener('input', () => {
                ta.style.height = 'auto';
                ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
            });
        }
        if (btn) btn.addEventListener('click', sendHomeMessage);
        const sessSel = document.getElementById('homeSessionSelect');
        if (sessSel) {
            sessSel.addEventListener('change', async () => {
                const sid = sessSel.value;
                syncHomeSessionBtn();
                if (window.setAISessionId) window.setAISessionId(sid);
                homeChatRestoredFor = null;
                await restoreHomeChat(true);
                if (window.syncAIChatViews) window.syncAIChatViews(sid);
            });
        }
        bindHomeSessionPicker();
        const newBtn = document.getElementById('homeNewChatBtn');
        if (newBtn) {
            newBtn.addEventListener('click', async () => {
                if (typeof window.dsnNewSession === 'function') {
                    await window.dsnNewSession();
                } else {
                    try {
                        const r = await (await fetch('/api/ai/sessions', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ title: '新对话' })
                        })).json();
                        if (r.code === 0 && r.data) {
                            if (window.setAISessionId) window.setAISessionId(r.data.id);
                            homeChatRestoredFor = null;
                            await restoreHomeChat(true);
                            await refreshHomeSessionList();
                        }
                    } catch (e) { }
                }
            });
        }
        const wbBtn = document.getElementById('homeOpenWorkbenchBtn');
        if (wbBtn) {
            wbBtn.addEventListener('click', () => {
                if (typeof window.showAIAssistant === 'function') window.showAIAssistant();
            });
        }
        const mic = document.getElementById('homeChatMic');
        if (mic) {
            mic.addEventListener('click', () => {
                if (window.CinemaASR) window.CinemaASR.toggle(ta);
            });
        }
        restoreHomeChat(false);
        refreshHomeSessionList();
        document.querySelectorAll('.home-rank-tab[data-src]').forEach(t =>
            t.addEventListener('click', () => switchRankSource(t.dataset.src)));
        document.querySelectorAll('.home-rank-tab[data-lib]').forEach(t =>
            t.addEventListener('click', () => switchLibRank(t.dataset.lib)));
        const rf = document.getElementById('homeRankRefresh');
        if (rf) rf.addEventListener('click', refreshRank);
        // round36：本周放送刷新
        const crf = document.getElementById('homeCalRefresh');
        if (crf) crf.addEventListener('click', () => loadCalendar(true));
        // 详情弹窗：点遮罩关闭
        const dm = document.getElementById('acgDetailModal');
        if (dm) dm.addEventListener('click', (e) => { if (e.target.id === 'acgDetailModal') closeAcgDetail(); });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && dm && dm.classList.contains('show')) closeAcgDetail();
        });
        // 窄屏用短提示，避免 placeholder 溢出截断
        const applyPh = () => {
            if (ta && ta.dataset.phWide) {
                ta.placeholder = window.innerWidth <= 860 ? ta.dataset.phNarrow : ta.dataset.phWide;
            }
        };
        applyPh();
        window.addEventListener('resize', applyPh);
    }

    /* round161：原生 select 弹层在暗色皮肤下会透出背景图，文字看不清。
       select 只做数据源，入口换成 body 级不透明菜单。 */
    function bindHomeSessionPicker() {
        const sel = document.getElementById('homeSessionSelect');
        const btn = document.getElementById('homeSessionBtn');
        if (!sel || !btn || btn.dataset.bound) return;
        btn.dataset.bound = '1';
        let menu = null;
        const close = () => { if (menu) menu.hidden = true; };
        const open = () => {
            if (!menu) {
                menu = document.createElement('div');
                menu.className = 'hsm-menu';
                menu.addEventListener('click', (e) => {
                    const item = e.target.closest('.hsm-item');
                    if (!item) return;
                    sel.value = item.dataset.sid;
                    close();
                    sel.dispatchEvent(new Event('change', { bubbles: true }));
                });
                document.body.appendChild(menu);
            }
            const rect = btn.getBoundingClientRect();
            const width = Math.max(190, Math.min(280, Math.max(rect.width, 190)));
            menu.style.width = width + 'px';
            menu.innerHTML = Array.from(sel.options).map((o) =>
                '<button type="button" class="hsm-item' + (o.selected ? ' on' : '') + '" data-sid="'
                + esc(o.value) + '">' + esc(o.textContent) + '</button>').join('');
            menu.hidden = false;
            const h = Math.min(menu.scrollHeight, 320);
            let top = rect.bottom + 6;
            if (top + h > window.innerHeight - 12) top = Math.max(12, rect.top - 6 - h);
            menu.style.top = top + 'px';
            menu.style.left = Math.max(12, Math.min(rect.right - width, window.innerWidth - 12 - width)) + 'px';
            const on = menu.querySelector('.hsm-item.on');
            if (on) on.scrollIntoView({ block: 'nearest' });
        };
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (menu && !menu.hidden) close(); else open();
        });
        document.addEventListener('click', (e) => {
            if (menu && !menu.hidden && !menu.contains(e.target) && e.target !== btn) close();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
        window.addEventListener('resize', close);
    }

    window.Home = Object.assign(window.Home || {}, {
        showHome, hideHome, showAcgBoard, hideAcgBoard, bindHome, openAcgDetail, closeAcgDetail,
        switchAcgPeriod, switchAcgCat, switchSubTab, askPreset, loadCuratedStage
    });
    if (!window.Home.syncFromSession) window.Home.syncFromSession = async function (sid) { window.setAISessionId?.(sid); await restoreHomeChat(true); };
    if (!window.Home.refreshSessions) window.Home.refreshSessions = refreshHomeSessionList;
})();

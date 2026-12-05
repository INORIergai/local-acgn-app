/* ============================================================
   CinemaVault · watch-story.js —— 观看统计故事化（P2）
   ------------------------------------------------------------
   后端 GET /api/stats/story?type=  返回 { stories:[{title,text,facts}] }
   把「1970 部 / 827 部」这种数字改写成能读的句子。

   设计：
     · 挂在侧栏「数据统计」下方，不新建视图（用户不用多学一个入口）
     · 全部 textContent 渲染（facts 里是后端算好的数字，不含用户输入）
     · 拉不到就静默不显示，不报错打扰
     · 支持 ?type= 跟随隐私口径（一般库/隐私库分开算）
   ============================================================ */
(function () {
    'use strict';

    const HOST_ID = 'cvWatchStory';

    function ensureHost() {
        let host = document.getElementById(HOST_ID);
        if (host) return host;
        // 插在侧栏「数据统计」区块之后
        const anchor = document.querySelector('.sidebar-section .stats-row');
        const section = anchor ? anchor.closest('.sidebar-section') : null;
        if (!section) return null;
        host = document.createElement('div');
        host.id = HOST_ID;
        host.className = 'cv-story';
        host.hidden = true;
        section.appendChild(host);
        return host;
    }

    function render(stories) {
        const host = ensureHost();
        if (!host) return;
        host.textContent = '';
        if (!stories || !stories.length) { host.hidden = true; return; }

        const head = document.createElement('div');
        head.className = 'cv-story-head';
        head.textContent = '你的观看故事';
        host.appendChild(head);

        stories.forEach((s) => {
            const card = document.createElement('div');
            card.className = 'cv-story-card';

            const t = document.createElement('div');
            t.className = 'cv-story-title';
            t.textContent = s.title || '';

            const p = document.createElement('div');
            p.className = 'cv-story-text';
            p.textContent = s.text || '';

            card.appendChild(t);
            card.appendChild(p);
            // facts 悬停可看依据
            if (s.facts) card.title = JSON.stringify(s.facts);
            host.appendChild(card);
        });
        host.hidden = false;
    }

    async function load(type) {
        try {
            const qs = type ? '?type=' + encodeURIComponent(type) : '';
            const r = await fetch('/api/stats/story' + qs);
            const j = await r.json();
            if (!j || j.code !== 0 || !j.data) { render([]); return; }
            render(j.data.stories || []);
        } catch (e) {
            render([]);      // 静默失败，不显示半截内容
        }
    }

    window.WatchStory = { load, render };

    /* 自动加载：等登录态就绪再拉（未登录时接口返回 401，拉了也白拉）。
       延迟 3s 避开启动高峰；失败静默。 */
    function autoLoad() {
        setTimeout(() => { load(); }, 3000);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoLoad);
    } else {
        autoLoad();
    }
})();

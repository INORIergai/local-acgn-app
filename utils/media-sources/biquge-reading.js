/**
 * 网文在线阅读适配器（v6.9.5）
 * ------------------------------------------------------------------
 * 目标：给「网文」板块一个真正能搜、能读、能记进度的源。
 *
 * 为什么选 biquge365.net：
 *   - 搜索是服务端渲染的 POST（/s.php），不需要 JS、不需要登录、没有人机验证；
 *   - 目录页 /newbook/<id>/ 一次给出全部章节（实测单本 678 章），不用翻页；
 *   - 正文在 #txt 里，纯 <br> 分行，清洗简单，没有防盗链图片。
 *   其它常见笔趣阁镜像要么 SPA（正文靠 JS 注入，直连拿不到）、要么被
 *   Cloudflare 质询、要么搜索页 404 —— 逐个实测过，只有这条链路是通的。
 *
 * 安全：只允许 biquge365.net 一个域名；关键词只进 POST body，绝不拼进 URL；
 *   章节/详情地址必须是本站相对路径解析出来的，不接受任意 URL。
 */
'use strict';

const cheerio = require('cheerio');
const net = require('node:net');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ORIGIN = 'https://www.biquge365.net';
const HOSTS = new Set(['www.biquge365.net', 'biquge365.net']);

/** 只放行本站；拒绝 IP 直连、内网、回环（SSRF 防线） */
function assertBiquHost(raw) {
    let u;
    try { u = new URL(String(raw || '')); } catch (e) { throw new Error('地址无效'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('协议不允许');
    const h = u.hostname.toLowerCase();
    if (net.isIP(h)) throw new Error('拒绝 IP 直连');
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) throw new Error('拒绝内网地址');
    if (!HOSTS.has(h)) throw new Error('目标不在白名单');
    return u;
}

module.exports = function registerBiquge(deps) {
    const { clean, abs, imgProxy } = deps;

    async function fetchHtml(url, referer, method, body) {
        const engine = require('./engine');
        const headers = { 'User-Agent': UA, Accept: 'text/html,*/*' };
        if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
        const r = await engine.grab(url, {
            method: method || 'GET',
            body,
            timeout: 20000,
            headers,
            referer: referer || ORIGIN + '/',
        });
        if (!r.ok || !r.text) throw new Error(r.error || ('HTTP ' + r.status));
        return r.text;
    }

    const adapter = {
        id: 'biquge365',
        name: '笔趣阁',
        kind: 'novel',
        board: 'webnovel',
        catalogUrl: ORIGIN + '/',

        /* 首页推荐位当书墙：/ 上全是 /book/<id>/ 的卡片 */
        async catalog() {
            const html = await fetchHtml(ORIGIN + '/', ORIGIN + '/');
            const $ = cheerio.load(html);
            const byId = new Map();
            $('a[href*="/book/"]').each((i, el) => {
                const href = abs(ORIGIN + '/', $(el).attr('href') || '');
                const id = (/\/book\/(\d+)/.exec(href) || [])[1];
                if (!id || byId.has(id)) return;
                const name = clean($(el).text()) || clean($(el).attr('title') || '');
                if (!name || name.length < 2) return;
                const card = $(el).closest('li, .item, .bookbox, .hot, div');
                const img = card.find('img').first();
                const rawCover = img.attr('src') || img.attr('data-src') || '';
                const author = clean(card.find('.author, .s4, .info').first().text()).slice(0, 30);
                byId.set(id, {
                    name,
                    url: abs(ORIGIN + '/', '/book/' + id + '/'),
                    cover: rawCover ? imgProxy(abs(ORIGIN + '/', rawCover), ORIGIN + '/') : '',
                    author,
                    latest: '',
                });
            });
            return Array.from(byId.values()).slice(0, 36);
        },

        /* 搜索：POST /s.php，字段 s=关键词、type=articlename|author。
           关键词只进 body，不拼 URL —— 从源头断掉注入与 SSRF。 */
        async search(q) {
            const kw = String(q || '').trim().slice(0, 60);
            if (!kw) return [];
            const body = 's=' + encodeURIComponent(kw) + '&type=articlename';
            const html = await fetchHtml(ORIGIN + '/s.php', ORIGIN + '/', 'POST', body);
            const $ = cheerio.load(html);
            const items = [];
            const seen = new Set();
            $('a[href*="/book/"]').each((i, el) => {
                const href = abs(ORIGIN + '/', $(el).attr('href') || '');
                const id = (/\/book\/(\d+)/.exec(href) || [])[1];
                if (!id || seen.has(id)) return;
                const name = clean($(el).text()) || clean($(el).attr('title') || '');
                if (!name || name.length < 2) return;
                seen.add(id);
                const card = $(el).closest('li, tr, .item, div');
                const img = card.find('img').first();
                const rawCover = img.attr('src') || img.attr('data-src') || '';
                /* 作者一般紧跟书名出现在同一段文本里，形如「书名 作者：xxx」。
                   只切一次「作者」，取到第一个空白为止，避免把后续分类/状态吞进来。 */
                let author = '';
                const metaText = clean(card.text());
                const cut = metaText.indexOf('作者');
                if (cut >= 0) {
                    const tail = metaText.slice(cut + 2).replace(/^[：:\s]+/, '');
                    author = tail.split(/[\s　·|/]+/)[0].slice(0, 20);
                }
                items.push({
                    name,
                    url: abs(ORIGIN + '/', '/book/' + id + '/'),
                    cover: rawCover ? imgProxy(abs(ORIGIN + '/', rawCover), ORIGIN + '/') : '',
                    author,
                    latest: '',
                });
            });
            return items.slice(0, 24);
        },

        /* 目录：/newbook/<id>/ 一次给全（实测 678 章）；拿不到就退回 /book/<id>/ */
        async chapters(detailUrl) {
            assertBiquHost(detailUrl);
            const id = (/\/book\/(\d+)/.exec(detailUrl) || [])[1];
            if (!id) throw new Error('作品地址里没有 id');
            let html = '';
            try {
                html = await fetchHtml(ORIGIN + '/newbook/' + id + '/', detailUrl);
            } catch (e) { /* 退回详情页 */ }
            let $ = cheerio.load(html || '');
            let links = $('a[href*="/chapter/' + id + '/"]');
            if (!links.length) {
                html = await fetchHtml(detailUrl, ORIGIN + '/');
                $ = cheerio.load(html);
                links = $('a[href*="/chapter/' + id + '/"]');
            }
            const title = clean($('h1').first().text())
                || clean($('meta[property="og:novel:book_name"]').attr('content') || '')
                || clean($('title').text()).split('_')[0];
            const coverRaw = $('meta[property="og:image"]').attr('content')
                || $('#fmimg img, .info img, .bookimg img').first().attr('src') || '';
            const cover = coverRaw ? abs(ORIGIN + '/', coverRaw) : '';
            const seen = new Set();
            const chapters = [];
            links.each((i, el) => {
                const href = abs(ORIGIN + '/', $(el).attr('href') || '');
                if (seen.has(href)) return;
                seen.add(href);
                const name = clean($(el).text());
                if (!name || /^(开始阅读|目录|返回|上一页|下一页)$/.test(name)) return;
                chapters.push({ name, url: href });
            });
            return {
                title,
                cover: cover ? imgProxy(cover, detailUrl) : '',
                chapters,
            };
        },

        /* 正文：#txt 里是纯 <br> 分行的文本，转成 <p> 让阅读器能按段落锚定 */
        async read(chapterUrl) {
            assertBiquHost(chapterUrl);
            const html = await fetchHtml(chapterUrl, ORIGIN + '/');
            const $ = cheerio.load(html);
            const title = clean($('h1').first().text())
                || clean($('title').text()).split('_')[1] || clean($('title').text()).split('_')[0];
            const box = $('#txt').length ? $('#txt') : $('.content, #content');
            // 广告行（"一秒记住【笔趣阁】"之类）与站点推广要剔掉
            box.find('script, iframe, object, embed, link, style, .ads, .ad').remove();
            box.find('*').each((i, el) => {
                const attrs = el.attribs || {};
                Object.keys(attrs).forEach((k) => {
                    if (/^on/i.test(k)) delete attrs[k];
                    if (k === 'href' && /^javascript:/i.test(attrs[k] || '')) attrs[k] = '#';
                });
            });
            // 先把 <br> 换成换行标记，再按行切成段落
            box.find('br').replaceWith('\n');
            const rawLines = String(box.html() || '')
                .replace(/<[^>]*>/g, '\n')          // 剩下的内联标签当换行
                .replace(/&nbsp;/g, ' ')
                .split('\n');
            const skipRe = /(一秒记住|笔趣阁|biquge365|最新章节|无弹窗|读台湾小说|请记住本站|手机版阅读|加入书签)/;
            const paras = [];
            for (const line of rawLines) {
                const text = line.replace(/\s+/g, ' ').trim();
                if (!text) continue;
                if (skipRe.test(text)) continue;
                if (text.length < 2) continue;
                paras.push(text);
            }
            const content = paras.map((p) => '<p>' + escapeHtml(p) + '</p>').join('\n');
            return {
                title,
                isHtml: true,
                content,
                chars: paras.join('').length,
            };
        },
    };

    deps.ADAPTERS[adapter.id] = adapter;
    return adapter;
};

function escapeHtml(s) {
    return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

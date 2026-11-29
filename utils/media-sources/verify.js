/**
 * utils/media-sources/verify.js —— round185 A2「人机验证救回」
 * ------------------------------------------------------------------
 * 背景：源站里有一批是 Cloudflare / 安全狗挡着的，fetch 拿到 403 + 验证页。
 * 这类源不是坏了，是**需要人过一次验证**。Kazumi 的做法是开 WebView 让用户点，
 * 点完复用同一会话的 Cookie。
 *
 * 我们的做法：
 *   1. launchPersistentContext（有头）打开源首页，用户自己过验证；
 *   2. 轮询页面内容，验证特征消失 = 过了；
 *   3. storageState 导出 cookies 落盘（engine.saveSourceCookies）；
 *   4. 之后 engine 的所有请求自动带这份 Cookie（sourceCookieHeader）。
 *
 * ★ 只在用户主动点「去验证」时调用，绝不后台偷偷弹窗。
 * ★ 同一时刻只允许一个验证窗口（多人点会抢焦点，反而过不去）。
 */
const path = require('path');
const engine = require('./engine');

let busySourceId = null;   // 互斥：当前正在验证哪个源

const CAPTCHA_RE = /(Just a moment|cf-challenge|challenge-platform|Enable JavaScript and cookies|Attention Required|请完成安全验证|人机验证|滑动验证|请输入验证码|访问验证)/i;

/** 只允许 http/https；拒绝 localhost / 回环 / 私有与保留地址（SSRF 防线） */
function assertPublicHttpUrl(raw) {
    let u;
    try { u = new URL(String(raw || '')); } catch (e) { throw new Error('登录地址无效'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('登录地址必须是 http/https');
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '::1' || h === '[::1]'
        || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)
        || /^0\./.test(h) || /\.local$/.test(h) || /\.internal$/.test(h)) {
        throw new Error('拒绝访问内网地址');
    }
    return u;
}

/**
 * v6.9.6 · 打开可见窗口让用户登录 / 过验证，完成后按「站点」保存 Cookie。
 *
 * 与 verifySource 的区别：
 *   - verifySource 按 sourceId 存，只有 media_sources 配置里的视频源能用；
 *   - 这里按 host 存（engine.saveHostCookies），在线阅读适配器也能直接受益，
 *     不需要它们出现在视频源配置里。
 *
 * 判定「已完成」的两条通用信号：
 *   1) 页面上不再有密码输入框（登录页特征消失）；
 *   2) 页面不再命中 CAPTCHA_RE（挑战页特征消失）。
 * 两者同时满足即认为完成，避免刚打开就被判过。
 */
async function verifyHostLogin(opts = {}) {
    if (busySourceId) {
        return { ok: false, passed: false, cookies: 0,
                 reason: `正在处理另一个登录窗口（${busySourceId}），请先完成或关闭那个窗口` };
    }
    let target;
    try { target = assertPublicHttpUrl(opts.url); } catch (e) {
        return { ok: false, passed: false, cookies: 0, reason: e.message };
    }
    const host = String(opts.host || target.hostname).toLowerCase();
    const label = String(opts.label || host);
    const timeout = Math.min(Number(opts.timeout) || 180000, 300000);
    const safeName = host.replace(/[^a-z0-9.-]/g, '_');
    const profileDir = path.join(engine.COOKIE_DIR, 'profile-host-' + safeName);

    busySourceId = label;
    let ctx = null;
    try {
        const { chromium } = require('playwright');
        ctx = await chromium.launchPersistentContext(profileDir, {
            headless: false,
            viewport: { width: 1180, height: 820 },
            locale: 'zh-CN',
            ignoreHTTPSErrors: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled']
        });
        const page = ctx.pages()[0] || await ctx.newPage();
        await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => { /* 超时也继续等 */ });

        const deadline = Date.now() + timeout;
        let passed = false;
        let sawLoginForm = false;
        while (Date.now() < deadline) {
            await page.waitForTimeout(2500);
            let snap = { ready: false, hasPwd: true, challenge: true };
            try {
                snap = await page.evaluate(() => {
                    const html = document.documentElement.outerHTML.slice(0, 8000);
                    return {
                        ready: true,
                        hasPwd: !!document.querySelector('input[type="password"]'),
                        challenge: /(Just a moment|cf-challenge|challenge-platform|Enable JavaScript and cookies|Attention Required|请完成安全验证|人机验证|滑动验证|请输入验证码|访问验证)/i.test(html),
                    };
                });
            } catch (e) { /* 页面正在跳转，下一轮再看 */ }
            if (!snap.ready) continue;
            if (snap.hasPwd) sawLoginForm = true;
            if (!snap.hasPwd && !snap.challenge) { passed = true; break; }
        }

        // 不论判定如何都导一次：用户可能已经完成，只是页面还挂着残留文案
        let cookies = [];
        try {
            const state = await ctx.storageState();
            cookies = (state && state.cookies) || [];
            if (cookies.length) engine.saveHostCookies(host, cookies);
        } catch (e) { /* 导出失败当作没完成 */ }

        return {
            ok: true,
            passed,
            cookies: cookies.length,
            host,
            sawLoginForm,
            reason: passed ? '' : (cookies.length
                ? '窗口已关闭，但没检测到明确的完成状态。Cookie 已保存，若站点仍提示未登录可再点一次'
                : '等待超时，没有拿到任何 Cookie。请确认窗口里已经完成登录/验证')
        };
    } catch (e) {
        return { ok: false, passed: false, cookies: 0, host, reason: '浏览器启动失败：' + (e.message || e) };
    } finally {
        busySourceId = null;
        if (ctx) { try { await ctx.close(); } catch (e) { /* 已关闭 */ } }
    }
}

/**
 * 打开有头浏览器让用户过验证。
 * @returns {{ok:boolean, passed:boolean, cookies:number, reason?:string}}
 */
async function verifySource(sourceId, opts = {}) {
    if (busySourceId) {
        return { ok: false, passed: false, cookies: 0,
                 reason: `正在验证另一个源（${busySourceId}），请先完成或关闭那个窗口` };
    }
    const src = engine.getSource(sourceId);
    if (!src) return { ok: false, passed: false, cookies: 0, reason: '源不存在：' + sourceId };
    if (!src.host) return { ok: false, passed: false, cookies: 0, reason: '该源没有可访问域名，无法验证' };

    busySourceId = sourceId;
    const timeout = Math.min(Number(opts.timeout) || 120000, 240000);
    const target = opts.url || ('https://' + src.host + '/');
    const safeName = encodeURIComponent(String(sourceId)).replace(/[^\w.-]/g, '_');
    const profileDir = path.join(engine.COOKIE_DIR, 'profile-' + safeName);

    let ctx = null;
    try {
        const { chromium } = require('playwright');
        ctx = await chromium.launchPersistentContext(profileDir, {
            headless: false,
            viewport: { width: 1280, height: 820 },
            locale: 'zh-CN',
            ignoreHTTPSErrors: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled']
        });
        const page = ctx.pages()[0] || await ctx.newPage();
        await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => { /* 超时也继续等 */ });

        const deadline = Date.now() + timeout;
        let passed = false;
        let lastLen = 0;
        while (Date.now() < deadline) {
            await page.waitForTimeout(2500);
            let html = '';
            try {
                // 只取前 8000 字符判断，整页 content() 在长页面上很慢
                html = await page.evaluate(() => document.documentElement.outerHTML.slice(0, 8000));
            } catch (e) { /* 页面可能正在跳转 */ }
            lastLen = html.length;
            if (html && html.length > 1500 && !CAPTCHA_RE.test(html)) { passed = true; break; }
        }

        // 不管过没过都存一次：用户可能已经点过了但页面还挂着残留文案
        let cookies = [];
        try {
            const state = await ctx.storageState();
            cookies = (state && state.cookies) || [];
            if (cookies.length) engine.saveSourceCookies(sourceId, cookies);
        } catch (e) { /* 导出失败就当没验证成功 */ }

        return {
            ok: true, passed, cookies: cookies.length,
            reason: passed ? '' : (lastLen < 500
                ? '页面没加载出来（可能被墙或源站已关）'
                : '等待超时，未检测到验证通过。窗口里的内容可能还在挑战页，可重新点一次')
        };
    } catch (e) {
        return { ok: false, passed: false, cookies: 0, reason: '浏览器启动失败：' + (e.message || e) };
    } finally {
        busySourceId = null;
        if (ctx) { try { await ctx.close(); } catch (e) { /* 已关闭 */ } }
    }
}

function verifyBusy() {
    return busySourceId;
}

module.exports = { verifySource, verifyHostLogin, verifyBusy };

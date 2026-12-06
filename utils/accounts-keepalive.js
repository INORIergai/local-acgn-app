/**
 * utils/accounts-keepalive.js —— 登录态保活巡检（v6.9.26）
 * ==================================================================
 * 为什么需要它
 * ------------------------------------------------------------------
 * Cookie 会自己过期（B 站 SESSDATA 通常 6 个月、夸克一个月、ESJ 会话更短）。
 * 过去的体验是：某天突然搜不到东西/放不出 1080P，用户完全不知道为什么。
 *
 * 这里做一个很轻的巡检：
 *   · 启动 10 分钟后第一次跑（避开启动高峰），之后每 12 小时一次
 *   · 只检查「本地确实存过 Cookie」的源（没登录过的不打扰）
 *   · 站点判定失效时写一条 notifications(type=account)，图标/文案指回设置页
 *   · 同一个源 24 小时内只提醒一次（避免每轮巡检都刷）
 *
 * 注意：这里只做**观测**，不自动重登（自动登录涉及验证码，反而更麻烦）。
 * ================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const accounts = require('./accounts');
const { cacheSub } = require('./cache-paths');

/** 启动后多久跑第一次（给扫描/刮削让路） */
const FIRST_DELAY_MS = 10 * 60 * 1000;
/** 之后每 12 小时 */
const KEEPALIVE_MS = 12 * 3600 * 1000;
/** 同一个源两次提醒的最小间隔 */
const REMIND_COOLDOWN_MS = 24 * 3600 * 1000;

let timer = null;
let running = false;

function statePath() {
    return cacheSub('accounts-keepalive.json');
}

function loadState() {
    try {
        const p = statePath();
        if (!fs.existsSync(p)) return {};
        const o = JSON.parse(fs.readFileSync(p, 'utf8'));
        return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
}

function saveState(state) {
    try {
        const p = statePath();
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) { /* 巡检状态写不进去不影响主流程 */ }
}

/**
 * 跑一轮巡检。
 * @returns {Promise<{checked:number, expired:string[], notified:string[]}>}
 */
async function runOnce(opts) {
    const forceNotify = !!(opts && opts.forceNotify);
    const out = { checked: 0, expired: [], notified: [] };
    if (running) return out;
    running = true;
    const state = loadState();
    try {
        for (const src of accounts.SOURCES) {
            const stored = accounts.readStored(src);
            if (!stored.has) {
                // 没登录过：清掉历史提醒标记，下次真要提醒时不会被冷却挡住
                if (state[src.id]) { delete state[src.id]; }
                continue;
            }
            out.checked += 1;
            let r = null;
            try {
                r = await accounts.check(src.id, { force: true });
            } catch (e) {
                // 网络错误不算「登录失效」：站点可能只是暂时打不开
                continue;
            }
            const prev = state[src.id] || {};
            if (r.ok) {
                prev.ok = true;
                prev.checkedAt = Date.now();
                prev.remindedAt = 0;
                state[src.id] = prev;
                continue;
            }
            out.expired.push(src.id);
            const lastRemind = Number(prev.remindedAt) || 0;
            if (!forceNotify && lastRemind && Date.now() - lastRemind < REMIND_COOLDOWN_MS) {
                prev.ok = false;
                prev.checkedAt = Date.now();
                state[src.id] = prev;
                continue;
            }
            try {
                const { addNotification } = require('./db');
                const extra = JSON.stringify({ accountId: src.id, action: 'relogin' });
                addNotification.run(
                    'account',
                    '登录已失效：' + src.name,
                    (r.error || '站点判定未登录') + '\n点这条通知可回设置重新登录。',
                    '#settings/paths',
                    '',
                    extra,
                    Date.now()
                );
                out.notified.push(src.id);
                prev.remindedAt = Date.now();
            } catch (e) {
                // 写通知失败（表不存在等）不影响巡检本身
            }
            prev.ok = false;
            prev.checkedAt = Date.now();
            state[src.id] = prev;
        }
    } finally {
        saveState(state);
        running = false;
    }
    return out;
}

/** 启动巡检（幂等：重复调用只会保留一个定时器） */
function start() {
    if (timer) return;
    const tick = () => {
        runOnce().then((r) => {
            if (r.notified.length) {
                console.log('[账号保活] 已提醒失效登录态：' + r.notified.join(', '));
            }
        }).catch((e) => {
            console.log('[账号保活] 巡检失败：' + e.message);
        });
    };
    timer = setTimeout(() => {
        tick();
        timer = setInterval(tick, KEEPALIVE_MS);
        if (timer.unref) timer.unref();
    }, FIRST_DELAY_MS);
    if (timer.unref) timer.unref();
    console.log('[账号保活] 已排程：' + Math.round(FIRST_DELAY_MS / 60000) + ' 分钟后首检，之后每 '
        + Math.round(KEEPALIVE_MS / 3600000) + ' 小时');
}

function stop() {
    if (timer) { clearTimeout(timer); clearInterval(timer); timer = null; }
}

module.exports = { start, stop, runOnce, _statePath: statePath };

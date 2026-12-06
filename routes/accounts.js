/**
 * routes/accounts.js —— 统一账号 / 登录态入口（v6.9.26）
 * ------------------------------------------------------------------
 *   GET  /api/accounts              全部源 + 登录状态（?probe=1 真的去站里验证）
 *   GET  /api/accounts/bridge       登录桥是否在线（前端据此决定按钮文案）
 *   POST /api/accounts/:id/login    打开登录窗，用户登录后自动抓 Cookie（长请求，最长 180s）
 *   POST /api/accounts/:id/cookie   手动填 Cookie（B 站 SESSDATA / Kmoe / 夸克 兜底通道）
 *   POST /api/accounts/:id/logout   清除登录态
 *   GET  /api/accounts/:id/check    单个源验一次（设置页「检查登录」按钮）
 *
 * 为什么不做成通用代理：登录地址全部来自 utils/accounts.js 的静态注册表，
 * 不接受前端传入的任意 URL（否则等于开了个 SSRF 洞）。
 */
'use strict';

const express = require('express');
const router = express.Router();
const accounts = require('../utils/accounts');

function ok(res, data, msg) { res.json({ code: 0, data, msg: msg || '' }); }
function fail(res, msg, code) { res.json({ code: code || -1, msg }); }

router.get('/bridge', (req, res) => {
    try {
        ok(res, { alive: accounts.bridgeAlive() });
    } catch (e) { fail(res, e.message); }
});

router.get('/', async (req, res) => {
    try {
        const probe = String(req.query.probe || '') === '1';
        const data = await accounts.list({ probe });
        ok(res, data);
    } catch (e) { fail(res, e.message); }
});

router.get('/:id/check', async (req, res) => {
    try {
        const src = accounts.getSource(req.params.id);
        if (!src) return fail(res, '未知账号：' + req.params.id);
        /* ?viaBrowser=1：用户点了「用本机浏览器验证」—— 允许拉起本机浏览器
           （ego-lite / Chrome / Edge）复用其登录态。默认关闭，避免自动巡检弹窗。 */
        const viaBrowser = String(req.query.viaBrowser || '') === '1';
        const r = await accounts.check(src.id, { force: true, viaBrowser });
        ok(res, r);
    } catch (e) { fail(res, e.message); }
});

router.post('/:id/login', async (req, res) => {
    const src = accounts.getSource(req.params.id);
    if (!src) return fail(res, '未知账号：' + req.params.id);
    try {
        const r = await accounts.startLogin(src.id);
        if (r.ok) {
            const who = r.user ? ('（' + r.user + '）') : '';
            return ok(res, r, '登录成功' + who + '，登录态已保存');
        }
        /* code=1 表示「没成但也没崩」：前端按提示语展示，不弹错误堆栈 */
        fail(res, r.error || '登录未完成', 1);
    } catch (e) {
        if (e.code === 'NO_BRIDGE' || e.code === 'BUSY') return fail(res, e.message, 2);
        fail(res, e.message);
    }
});

router.post('/:id/cookie', async (req, res) => {
    const src = accounts.getSource(req.params.id);
    if (!src) return fail(res, '未知账号：' + req.params.id);
    if (!src.manual) return fail(res, '这个源请用「登录」按钮，不支持手动填 Cookie');
    try {
        const raw = (req.body && (req.body.cookie || req.body.value)) || '';
        accounts.saveManualCookie(src, raw);
        const r = await accounts.check(src.id, { force: true });
        if (!r.ok) {
            // 与 B 站原有逻辑一致：存了但验不过就清掉，不留「看着已登录其实没用」
            accounts.clearStored(src);
            return fail(res, r.error || 'Cookie 已写入但验证未通过', 1);
        }
        ok(res, r, '已保存并验证通过' + (r.user ? ('：' + r.user) : ''));
    } catch (e) { fail(res, e.message); }
});

router.post('/:id/logout', (req, res) => {
    const src = accounts.getSource(req.params.id);
    if (!src) return fail(res, '未知账号：' + req.params.id);
    try {
        accounts.clearStored(src);
        delete accounts._probeCache[src.id];
        ok(res, { id: src.id }, '已清除登录态');
    } catch (e) { fail(res, e.message); }
});

module.exports = router;

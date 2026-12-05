/**
 * utils/net-guard.js —— 出站地址守卫（SSRF 防护）
 * ------------------------------------------------------------------
 * 原本 hostBlocked / assertSafeProxyUrl 只存在于 routes/media-source.js，
 * 引擎层（utils/media-sources/engine.js）要复用时只能复制 —— 两份实现必然漂移。
 * S6.2 把它们抽到这里，路由层改为 require 复用。
 *
 * 拦截范围（个人本地应用 threat model，与现网标准一致）：
 *   localhost / ::1 / 127.* / 10.* / 192.168.* / 172.16-31.* / 169.254.*（云元数据）/
 *   0.* / *.local / *.internal
 * 残余风险：按**字面 hostname** 判断，不做 DNS 解析 —— 攻击者若控制 DNS 把
 * 公网域名指向 127.0.0.1 可绕过。本应用不暴露端口、订阅源由用户自己配，
 * 该风险与现网同类实现一致，可接受。
 */
'use strict';

/** 是否是本机/私网/保留地址（true = 必须拒绝） */
function hostBlocked(u) {
    let host = '';
    try { host = new URL(u).hostname; } catch (e) { return true; }
    if (!host) return true;
    const h = host.toLowerCase();
    if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
    if (/^127\./.test(h)) return true;
    if (/^10\./.test(h)) return true;
    if (/^192\.168\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    if (/^169\.254\./.test(h)) return true;   // link-local / 云元数据
    if (/^0\./.test(h)) return true;
    if (/\.local$/.test(h) || /\.internal$/.test(h)) return true;
    return false;
}

/** 代理入口的统一白名单校验：仅 http/https，且拒绝本机/私网/保留地址。
 *  返回规范化后的 URL；任何不合法输入直接抛错（调用方转 400）。 */
function assertSafeProxyUrl(raw) {
    let parsed;
    try { parsed = new URL(String(raw || '')); } catch (e) { throw new Error('地址不合法'); }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('仅允许 http/https');
    if (hostBlocked(parsed.href)) throw new Error('拒绝代理内网地址');
    return parsed.href;
}

module.exports = { hostBlocked, assertSafeProxyUrl };

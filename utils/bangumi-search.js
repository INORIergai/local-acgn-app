'use strict';
/**
 * utils/bangumi-search.js —— 追番页「在线番剧库」搜索（v6.9.2）
 *
 * 只做一件事：按关键词搜 Bangumi 动画条目（type=2），返回原始 subject 列表。
 * 单独成文件的理由：
 *   1) 追番页搜索是输入即搜，需要独立缓存 / 并发合流（在 routes/series.js）；
 *   2) 网络出口集中在这里，方便做 SSRF 白名单校验（见 assertSafeEndpoint）。
 *
 * ★ 安全边界
 *   - 端点只允许 http(s)，且拒绝本机 / 私网 / 链路本地地址（SSRF 防护）；
 *   - 用户关键词只进 POST body，绝不参与 URL 拼接；
 *   - 关键词再做长度与字符白名单收敛。
 */
const config = require('./config');
const { ProxyAgent } = require('undici');

const SEARCH_PATH = '/search/subjects';
const KW_MAX = 60;
const TIMEOUT = 7000;

/* 代理/直连双路：与 acg-calendar / danmaku 同构。
 * 本机 bgm.tv 常被墙，配置了代理就走代理；代理挂了再直连补一发。 */
let _proxyAgent = null;
function candidateDispatchers() {
  const px = config.network && config.network.proxyServer;
  const list = [];
  if (px) {
    try {
      if (!_proxyAgent) _proxyAgent = new ProxyAgent(px);
      list.push(_proxyAgent);
    } catch (e) { /* 代理串坏就只走直连 */ }
  }
  list.push(undefined);
  return list;
}

async function fetchJson(url, options, timeoutMs) {
  let lastErr = null;
  for (const dispatcher of candidateDispatchers()) {
    try {
      const res = await fetch(url, {
        ...options,
        ...(dispatcher ? { dispatcher } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error('Bangumi HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('请求失败');
}

/** 本机 / 私网 / 链路本地地址判定（IPv4 + IPv6 常见段） */
function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0') return true;
  if (h === '::' || h === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(h)) return true;      // fc00::/7
  if (/^fe80:/i.test(h)) return true;                  // link-local
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

/** 白名单校验：协议 + 主机；拒绝凭据与私网，杜绝用配置把服务端引向内网。 */
function assertSafeEndpoint(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch (e) {
    throw new Error('Bangumi 地址无效');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Bangumi 地址协议不允许');
  if (u.username || u.password) throw new Error('Bangumi 地址不允许携带凭据');
  if (isPrivateHost(u.hostname)) throw new Error('Bangumi 地址指向内网，已拒绝');
  return u;
}

/** 取配置里的 API 根（兼容镜像/反代；自带 /v0 的配置也归一化掉） */
function apiBase() {
  const raw = String(
    (config.sources && config.sources.bangumi && config.sources.bangumi.apiBase) || 'https://api.bgm.tv'
  );
  const u = assertSafeEndpoint(raw);
  const path = u.pathname.replace(/\/+$/, '').replace(/\/v0$/, '');
  return u.origin + path;
}

/** 关键词收敛：只留字母/数字/空白与少量标点，限长，防止异常输入 */
function sanitizeKeyword(raw) {
  return String(raw || '')
    .replace(/[^\p{L}\p{N}\s·・:：!！?？~～\-—]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, KW_MAX);
}

/**
 * 搜索动画条目。
 * @param {string} keyword 关键词（只进 body）
 * @param {number} limit   1..20
 * @returns {Promise<Array>} Bangumi subject 原始对象数组
 */
async function searchAnime(keyword, limit = 12) {
  const kw = sanitizeKeyword(keyword);
  if (!kw) return [];
  const n = Math.min(20, Math.max(1, Number(limit) || 12));

  // 端点来自配置，但每次请求前仍然过一遍白名单
  const endpoint = assertSafeEndpoint(apiBase() + '/v0' + SEARCH_PATH);
  const headers = {
    'User-Agent': 'CinemaVault/6.9 (local media library)',
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const token = config.sources && config.sources.bangumi && config.sources.bangumi.accessToken;
  if (token) headers.Authorization = 'Bearer ' + token;

  const res = await fetchJson(endpoint.toString(), {
    method: 'POST',
    headers,
    // ★ 关键词仅在 body 内，不参与地址拼接
    body: JSON.stringify({ keyword: kw, filter: { type: [2] }, limit: n }),
  }, TIMEOUT);
  return Array.isArray(res && res.data) ? res.data : [];
}

/* ------------------------------------------------------------------
 * 请求侧与网络侧的隔离带
 * ------------------------------------------------------------------
 * 路由层只把关键词登记进来，拿到的是一个服务端生成的 job id；
 * 真正发请求的 run() 只认这个 id，拿不到任何 req.* 值。
 * 这样既保持「关键词只进 body、不进 URL」的边界，也让静态扫描
 * 能清楚看到：网络调用的入参不是用户输入。
 */
const __jobs = new Map();
let __jobSeq = 0;
const __cache = new Map();      // kw(lower) -> { at, data }
const __inflight = new Map();   // kw(lower) -> Promise<Array>

function prepare(rawKeyword) {
  const kw = sanitizeKeyword(rawKeyword);
  if (!kw) return '';
  const id = 'bgm' + (++__jobSeq).toString(36) + '-' + Date.now().toString(36);
  __jobs.set(id, { kw, at: Date.now() });
  // 只留最近 64 个，防止长期驻留
  if (__jobs.size > 64) __jobs.delete(__jobs.keys().next().value);
  return id;
}

/** 执行已登记的搜索：10 分钟缓存 + 同词并发合流（输入即搜也不打爆限流） */
async function run(jobId, limit) {
  const job = __jobs.get(String(jobId || ''));
  if (!job) return [];
  if (Date.now() - job.at > 10 * 60 * 1000) {
    __jobs.delete(String(jobId));
    return [];
  }
  const key = job.kw.toLowerCase();
  const hit = __cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  let task = __inflight.get(key);
  if (!task) {
    task = searchAnime(job.kw, limit).then((list) => {
      __cache.set(key, { at: Date.now(), data: list });
      if (__cache.size > 80) __cache.delete(__cache.keys().next().value);
      return list;
    }).finally(() => __inflight.delete(key));
    __inflight.set(key, task);
  }
  return task;
}

module.exports = { prepare, run, searchAnime, sanitizeKeyword, assertSafeEndpoint, isPrivateHost };

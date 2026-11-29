/**
 * 在线 ASR（语音识别）· 2026-11-29
 * ============================================================
 * 为什么需要：桌面端的 Web SpeechRecognition 依赖 Google 在线服务，
 * 在 Electron 里多数情况直接报 network 错；要给「按住说话」一个能用的兜底，
 * 就得自己录音 + 调各家 ASR 的 HTTP 接口。
 *
 * 协议分两类：
 *   ① OpenAI 兼容转录：POST {base}/audio/transcriptions（multipart 表单）
 *      —— OpenAI（whisper-1 / gpt-4o-transcribe）、硅基流动（SenseVoice）、自定义服务
 *   ② 阿里云百炼 Qwen3-ASR-Flash：OpenAI 兼容的 chat/completions，
 *      音频放 messages[].content[].input_audio.data（Data URI），没有 /audio/transcriptions
 *
 * 配置存 <userData>/asr-config.json（与 tts-config.json 并列），Key 不回传前端。
 * URL 只允许 http/https 且不带内嵌凭据；不拒绝私网（本地/自建 ASR 是正常用法）。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');

function runtimeDir() {
    if (process.env.APPDATA) return path.join(process.env.APPDATA, 'CinemaVault');
    return path.join(__dirname, '..', '..');
}
const CONFIG_FILE = path.join(runtimeDir(), 'asr-config.json');

const PROVIDERS = {
    browser: {
        label: '浏览器内置',
        kind: 'browser',
        hint: 'Web Speech API，免配置；桌面端依赖系统/谷歌在线服务，常常不可用。',
    },
    openai: {
        label: 'OpenAI',
        kind: 'openai-transcribe',
        baseUrl: 'https://api.openai.com/v1',
        models: ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'],
        hint: 'gpt-4o-transcribe 识别更准；whisper-1 更便宜。',
    },
    siliconflow: {
        label: '硅基流动',
        kind: 'openai-transcribe',
        baseUrl: 'https://api.siliconflow.cn/v1',
        models: ['FunAudioLLM/SenseVoiceSmall'],
        hint: 'SenseVoice 中文识别快且便宜，按音频时长计费。',
    },
    dashscope: {
        label: '阿里云百炼',
        kind: 'dashscope-asr',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        models: ['qwen3-asr-flash'],
        hint: 'Qwen3-ASR-Flash：单次 ≤5 分钟 / ≤10MB，支持中英混说与方言。',
    },
    custom: {
        label: '自定义（OpenAI 兼容）',
        kind: 'openai-transcribe',
        baseUrl: '',
        models: [],
        hint: '任何兼容 POST {base}/audio/transcriptions 的服务（自建 faster-whisper、one-api 等）。',
    },
};

const DEFAULTS = {
    engine: 'browser',      // browser | openai | siliconflow | dashscope | custom
    language: 'zh',
    timeoutMs: 60000,
    providers: {
        openai: { apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-transcribe' },
        siliconflow: { apiKey: '', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall' },
        dashscope: { apiKey: '', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-asr-flash' },
        custom: { apiKey: '', baseUrl: '', model: '' },
    },
};

let _cache = null;

function mergeProviders(def, user) {
    const keys = new Set([...Object.keys(def || {}), ...Object.keys(user || {})]);
    const out = {};
    for (const k of keys) out[k] = Object.assign({}, (def || {})[k] || {}, (user || {})[k] || {});
    return out;
}

function read() {
    if (_cache) return _cache;
    let user = {};
    try { if (fs.existsSync(CONFIG_FILE)) user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
    catch (e) { user = {}; }
    _cache = Object.assign({}, DEFAULTS, user);
    _cache.providers = mergeProviders(DEFAULTS.providers, user.providers || {});
    return _cache;
}

function write(patch) {
    const cur = read();
    const next = Object.assign({}, cur, patch || {});
    if (patch && patch.providers) next.providers = mergeProviders(cur.providers, patch.providers);
    _cache = next;
    try {
        fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
    } catch (e) {
        console.error('[ASR] 配置写入失败：', e.message);
    }
    return next;
}

/** 脱敏视图：apiKey 只给「是否配置 + 掩码」 */
function publicView() {
    const c = read();
    const providers = {};
    for (const [id, p] of Object.entries(c.providers || {})) {
        const key = String(p.apiKey || '');
        providers[id] = {
            configured: !!key,
            apiKeyMasked: key ? key.slice(0, 4) + '…' + key.slice(-3) : '',
            baseUrl: p.baseUrl || '',
            model: p.model || '',
        };
    }
    return {
        engine: c.engine,
        language: c.language,
        timeoutMs: c.timeoutMs,
        providers,
        configFile: CONFIG_FILE,
        catalog: Object.entries(PROVIDERS).map(([id, m]) => ({
            id, label: m.label, kind: m.kind, hint: m.hint, baseUrl: m.baseUrl || '', models: m.models || [],
        })),
    };
}

/* ---------------- 网络 ---------------- */

function normalizeBase(raw, label) {
    const s = String(raw || '').trim();
    if (!s) throw new Error((label || 'API 地址') + '未配置');
    let u;
    try { u = new URL(s); } catch (e) { throw new Error((label || 'API 地址') + '无效：' + s); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http/https 协议');
    if (u.username || u.password) throw new Error('API 地址不能携带用户名/密码');
    return s.replace(/\/+$/, '');
}

function networkProxy() {
    try { return (require('../config').network || {}).proxyServer || ''; } catch (e) { return ''; }
}

function request(url, opt) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(url); } catch (e) { return reject(new Error('URL 无效')); }
        const isHttps = u.protocol === 'https:';
        const mod = isHttps ? https : http;
        let agent;
        const proxy = opt.proxy || networkProxy();
        if (proxy && isHttps) {
            try {
                const { HttpsProxyAgent } = require('https-proxy-agent');
                agent = new HttpsProxyAgent(proxy);
            } catch (e) { /* 直连 */ }
        }
        let settled = false;
        const fail = (e) => { if (!settled) { settled = true; reject(e); } };
        const ok = (v) => { if (!settled) { settled = true; resolve(v); } };

        const req = mod.request({
            hostname: u.hostname,
            port: u.port || (isHttps ? 443 : 80),
            path: u.pathname + u.search,
            method: opt.method || 'POST',
            agent,
            timeout: opt.timeoutMs || 60000,
            headers: opt.headers || {},
        }, (res) => {
            const chunks = [];
            res.on('data', d => chunks.push(d));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                const text = buf.toString('utf8');
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    let msg = text.slice(0, 400);
                    try {
                        const j = JSON.parse(text);
                        msg = (j.error && (j.error.message || j.error.code)) || j.message || msg;
                    } catch (e) { /* 原样 */ }
                    if (res.statusCode === 401 || res.statusCode === 403) return fail(new Error('鉴权失败（API Key 无效）：' + msg));
                    if (res.statusCode === 429) return fail(new Error('触发限流，稍后再试：' + msg));
                    return fail(new Error('HTTP ' + res.statusCode + '：' + msg));
                }
                ok({ buf, text, headers: res.headers });
            });
        });
        req.on('timeout', () => { req.destroy(); fail(new Error('识别请求超时（' + (opt.timeoutMs || 60000) + 'ms）')); });
        req.on('error', (e) => {
            const code = e.code || '';
            if (code === 'ENOTFOUND') return fail(new Error('域名解析失败：' + u.hostname));
            if (code === 'ECONNREFUSED') return fail(new Error('连接被拒绝：' + u.hostname));
            if (code === 'ETIMEDOUT') return fail(new Error('连接超时：' + u.hostname + '（国内直连可能需要代理）'));
            fail(e);
        });
        if (opt.body) req.write(opt.body);
        req.end();
    });
}

/* ---------------- 识别 ---------------- */

/**
 * @param {Buffer} audioBuf  录音数据
 * @param {string} mime      如 audio/webm / audio/wav
 * @param {object} opt       { engine, language, providerId }
 * @returns {Promise<{text:string, engine:string, costMs:number}>}
 */
async function transcribe(audioBuf, mime, opt = {}) {
    const c = read();
    const engine = String(opt.engine || c.engine || 'browser').toLowerCase();
    if (engine === 'browser') throw new Error('当前 ASR 引擎是「浏览器内置」，不支持服务端识别');
    const p = (c.providers || {})[engine];
    if (!p) throw new Error('未知的 ASR 引擎：' + engine);
    if (!p.apiKey) throw new Error(PROVIDERS[engine]?.label + ' 未配置 API Key（设置 → AI → 语音输入）');
    if (!audioBuf || !audioBuf.length) throw new Error('录音数据为空');
    if (audioBuf.length > 24 * 1024 * 1024) throw new Error('录音过大（>24MB），请说短一点');
    const base = normalizeBase(p.baseUrl, 'API 地址');
    const lang = String(opt.language || c.language || 'zh');
    const t0 = Date.now();

    let text = '';
    if (PROVIDERS[engine].kind === 'dashscope-asr') {
        text = await dashscopeTranscribe(base, p, audioBuf, mime, lang, c.timeoutMs);
    } else {
        text = await openaiTranscribe(base, p, audioBuf, mime, lang, c.timeoutMs);
    }
    return { text: String(text || '').trim(), engine, costMs: Date.now() - t0 };
}

function guessExt(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.includes('wav')) return { ext: 'wav', type: 'audio/wav' };
    if (m.includes('mp4') || m.includes('m4a')) return { ext: 'm4a', type: 'audio/mp4' };
    if (m.includes('ogg')) return { ext: 'ogg', type: 'audio/ogg' };
    if (m.includes('mpeg') || m.includes('mp3')) return { ext: 'mp3', type: 'audio/mpeg' };
    return { ext: 'webm', type: 'audio/webm' };
}

/** ① OpenAI 兼容：multipart/form-data 直传音频 */
async function openaiTranscribe(base, p, buf, mime, lang, timeoutMs) {
    const { ext, type } = guessExt(mime);
    const boundary = '----CVASR' + crypto.randomBytes(12).toString('hex');
    const parts = [];

    const field = (name, value) => {
        parts.push(Buffer.from(
            '--' + boundary + '\r\n' +
            'Content-Disposition: form-data; name="' + name + '"\r\n\r\n' +
            String(value) + '\r\n', 'utf8'));
    };
    field('model', p.model || 'whisper-1');
    if (lang) field('language', lang);
    field('response_format', 'json');
    parts.push(Buffer.from(
        '--' + boundary + '\r\n' +
        'Content-Disposition: form-data; name="file"; filename="speech.' + ext + '"\r\n' +
        'Content-Type: ' + type + '\r\n\r\n', 'utf8'));
    parts.push(buf);
    parts.push(Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8'));
    const body = Buffer.concat(parts);

    const r = await request(base + '/audio/transcriptions', {
        method: 'POST',
        timeoutMs,
        headers: {
            'Content-Type': 'multipart/form-data; boundary=' + boundary,
            'Content-Length': String(body.length),
            Authorization: 'Bearer ' + p.apiKey,
            'User-Agent': 'CinemaVault/6.9 OnlineASR',
        },
        body,
    });
    try {
        const j = JSON.parse(r.text);
        return j.text || j.result || (j.data && j.data.text) || '';
    } catch (e) {
        return r.text;   // 少数服务直接回纯文本
    }
}

/** ② 百炼 Qwen3-ASR-Flash：chat/completions + input_audio(Data URI) */
async function dashscopeTranscribe(base, p, buf, mime, lang, timeoutMs) {
    const { type } = guessExt(mime);
    const dataUri = 'data:' + type + ';base64,' + buf.toString('base64');
    const payload = {
        model: p.model || 'qwen3-asr-flash',
        messages: [{
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: dataUri } }],
        }],
        stream: false,
        asr_options: { enable_itn: true },
    };
    if (lang) payload.asr_options.language = lang;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const r = await request(base + '/chat/completions', {
        method: 'POST',
        timeoutMs,
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(body.length),
            Authorization: 'Bearer ' + p.apiKey,
            'User-Agent': 'CinemaVault/6.9 OnlineASR',
        },
        body,
    });
    const j = JSON.parse(r.text);
    const msg = j && j.choices && j.choices[0] && j.choices[0].message;
    return (msg && (msg.content || (Array.isArray(msg.content) ? msg.content.map(x => x.text).join('') : ''))) || '';
}

module.exports = { read, write, publicView, transcribe, PROVIDERS, CONFIG_FILE, DEFAULTS };

/**
 * 在线 TTS 引擎（2026-11-29）
 * ============================================================
 * 与本地引擎（breeze / gptsovits / vits / indextts）并列，engine 直接取 provider id：
 *   openai      OpenAI TTS（/v1/audio/speech，OpenAI 兼容协议）
 *   siliconflow 硅基流动（同协议，voice 形如 `模型名:音色`）
 *   dashscope   阿里云百炼 CosyVoice（DashScope 自有协议，没有 /audio/speech）
 *   custom      任意 OpenAI 兼容自建服务
 *   fishaudio   已有独立实现（utils/tts/fishaudio-engine.js），这里只做别名转发
 *
 * 共同约束：
 *   · Key 只从 tts-config.json 读，绝不回传前端；日志里也不打印。
 *   · baseUrl 必须是 http/https 且不带内嵌凭据。**不拒绝私网地址** ——
 *     本地模型/自建 TTS（127.0.0.1、192.168.x）正是本产品的核心用法，
 *     URL 来源是本机用户在设置页的输入，不是外部不可信输入。
 *   · 合成结果落缓存文件（与本地引擎同契约：返回 { path, cached, engine, bytes }），
 *     前端播放链路完全不用改。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');

/** 只允许 http/https、不允许 URL 内嵌账号密码 */
function normalizeBase(raw, label) {
    const s = String(raw || '').trim();
    if (!s) throw new Error((label || 'API 地址') + '未配置');
    let u;
    try { u = new URL(s); } catch (e) { throw new Error((label || 'API 地址') + '无效：' + s); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http/https 协议');
    if (u.username || u.password) throw new Error('API 地址不能携带用户名/密码');
    return s.replace(/\/+$/, '');
}

function joinUrl(base, suffix) {
    return String(base).replace(/\/+$/, '') + '/' + String(suffix).replace(/^\/+/, '');
}

/* ---------------- 内置音色表 ----------------
 * 说明：OpenAI 与百炼都没有「列音色」的公开接口，按官方文档固化成表；
 * 硅基流动有 /v1/audio/voice/list 但只列用户自定义音色，系统音色同样要固化成表。
 * 表项统一为 { id, name, tag }，前端下拉直接用。 */
const BUILTIN_VOICES = {
    openai: [
        // gpt-4o-mini-tts 支持 11 种；tts-1 / tts-1-hd 只有前 6 种
        { id: 'alloy', name: 'Alloy', tag: '中性' },
        { id: 'echo', name: 'Echo', tag: '男声' },
        { id: 'fable', name: 'Fable', tag: '叙事' },
        { id: 'onyx', name: 'Onyx', tag: '低沉男声' },
        { id: 'nova', name: 'Nova', tag: '女声' },
        { id: 'shimmer', name: 'Shimmer', tag: '柔和女声' },
        { id: 'ash', name: 'Ash', tag: 'gpt-4o-mini-tts' },
        { id: 'ballad', name: 'Ballad', tag: 'gpt-4o-mini-tts' },
        { id: 'coral', name: 'Coral', tag: 'gpt-4o-mini-tts' },
        { id: 'sage', name: 'Sage', tag: 'gpt-4o-mini-tts' },
        { id: 'verse', name: 'Verse', tag: 'gpt-4o-mini-tts' },
    ],
    siliconflow: [
        { id: 'alex', name: 'Alex', tag: '沉稳男声' },
        { id: 'benjamin', name: 'Benjamin', tag: '低沉男声' },
        { id: 'charles', name: 'Charles', tag: '磁性男声' },
        { id: 'david', name: 'David', tag: '欢快男声' },
        { id: 'anna', name: 'Anna', tag: '沉稳女声' },
        { id: 'bella', name: 'Bella', tag: '激情女声' },
        { id: 'claire', name: 'Claire', tag: '温柔女声' },
        { id: 'diana', name: 'Diana', tag: '欢快女声' },
    ],
    /* 百炼 CosyVoice 的 model 与 voice 必须匹配：v2 用 *_v2，v1 用无后缀。
     * 这里按 v2 系列固化成常用中文音色（官方音色表 30+ 个，取常用的 16 个）。 */
    dashscope: [
        { id: 'longxiaochun_v2', name: '龙小淳', tag: '知性女声' },
        { id: 'longxiaoxia_v2', name: '龙小夏', tag: '沉稳女声' },
        { id: 'longxiaocheng_v2', name: '龙小诚', tag: '男声' },
        { id: 'longxiaobai_v2', name: '龙小白', tag: '男声' },
        { id: 'longlaotie_v2', name: '龙老铁', tag: '东北男声' },
        { id: 'longshu_v2', name: '龙书', tag: '叙事女声' },
        { id: 'longshuo_v2', name: '龙硕', tag: '男声' },
        { id: 'longjing_v2', name: '龙婧', tag: '女声' },
        { id: 'longmiao_v2', name: '龙妙', tag: '女声' },
        { id: 'longyue_v2', name: '龙悦', tag: '女声' },
        { id: 'longyuan_v2', name: '龙媛', tag: '女声' },
        { id: 'longfei_v2', name: '龙飞', tag: '男声' },
        { id: 'longjielidou_v2', name: '龙杰力豆', tag: '童声' },
        { id: 'loongstella_v2', name: 'Stella', tag: '女声' },
        { id: 'loongbella_v2', name: 'Bella', tag: '女声' },
        { id: 'longanyang', name: '龙安洋', tag: '男声（v3）' },
    ],
};

const PROVIDER_META = {
    openai: {
        label: 'OpenAI',
        kind: 'openai-speech',
        hint: '在 platform.openai.com 创建 API Key；音色随模型不同，gpt-4o-mini-tts 支持自定义语气指令。',
    },
    siliconflow: {
        label: '硅基流动',
        kind: 'openai-speech',
        hint: 'cloud.siliconflow.cn 的 API Key。voice 需带模型前缀，选音色后会自动拼成「模型:音色」。',
    },
    dashscope: {
        label: '阿里云百炼',
        kind: 'dashscope',
        hint: '百炼控制台的 DashScope API Key。CosyVoice 没有 OpenAI 兼容的语音合成端点，走 DashScope 自有协议。',
    },
    custom: {
        label: '自定义（OpenAI 兼容）',
        kind: 'openai-speech',
        hint: '任何兼容 POST {base}/audio/speech 的服务，如自建 CosyVoice、Xinference、one-api 网关。',
    },
    fishaudio: {
        label: 'Fish Audio',
        kind: 'fishaudio',
        hint: '在语音面板里已单独支持，Settings 只做入口跳转。',
    },
};

class OnlineTtsEngine {
    /**
     * @param {object} cfg      完整 tts 配置（含 online.providers）
     * @param {object} opt      { provider, cacheDir, proxy }
     */
    constructor(cfg, opt = {}) {
        this.cfg = cfg || {};
        this.provider = opt.provider || '';
        this.cacheDir = opt.cacheDir || (cfg && cfg.cacheDir) || process.cwd();
        this.proxy = opt.proxy || '';
    }

    /* ---------- 与本地引擎一致的鸭子类型接口 ----------
     * routes/tts.js 的 /status、/start、/stop 等接口统一读 state / isRunning() / health()，
     * 在线引擎没有进程可管，这里给一组无副作用实现，避免整条状态轮询报
     * 「e.health is not a function」。 */
    get state() { return String((this.cfg?.online?.providers?.[this.provider] || {}).apiKey || '').trim() ? 'ready' : 'unconfigured'; }
    get progressMsg() { return ''; }
    get port() { return 0; }
    isRunning() { return false; }
    async health() {
        const c = this.providerConf();
        return { ok: !!c.apiKey, cloud: true, provider: this.provider, model: c.model || '' };
    }
    async start() {
        const c = this.providerConf();
        if (!c.apiKey) throw new Error(PROVIDER_META[this.provider]?.label + ' 未配置 API Key');
        return { ok: true, cloud: true, provider: this.provider, model: c.model || '' };
    }
    async stop() { return { ok: true, cloud: true }; }

    providerConf() {
        const on = (this.cfg && this.cfg.online) || {};
        const p = (on.providers || {})[this.provider] || {};
        return {
            apiKey: String(p.apiKey || '').trim(),
            baseUrl: String(p.baseUrl || '').trim(),
            model: String(p.model || '').trim(),
            voice: String(p.voice || '').trim(),
            format: String(on.format || 'mp3'),
            timeoutMs: Number(on.timeoutMs) || 60000,
        };
    }

    async synthesize(textOrOpt, maybeOpts = {}) {
        let text = '';
        let opts = {};
        if (typeof textOrOpt === 'string') { text = textOrOpt; opts = maybeOpts || {}; }
        else if (textOrOpt && typeof textOrOpt === 'object') { text = textOrOpt.text || ''; opts = textOrOpt; }
        text = String(text || '').trim();
        if (!text) throw new Error('合成文本为空');

        const c = this.providerConf();
        if (!c.apiKey) throw new Error(PROVIDER_META[this.provider]?.label + ' 未配置 API Key（设置 → AI → 语音输出）');
        if (!c.baseUrl) throw new Error('未配置 API 地址');

        const voice = String(opts.voice || c.voice || '').trim();
        if (!voice) throw new Error('未选择音色');
        const speed = opts.speed != null ? Number(opts.speed) : 1.0;

        const fmt = c.format === 'wav' ? 'wav' : 'mp3';
        const t0 = Date.now();

        // 缓存键：provider + 模型 + 音色 + 语速 + 文本
        const hash = crypto.createHash('sha256')
            .update(`online:${this.provider}:${c.model}:${voice}:${fmt}:${speed}:${text}`)
            .digest('hex').slice(0, 32);
        const cachePath = path.join(this.cacheDir, `${hash}.${fmt}`);
        try { fs.mkdirSync(this.cacheDir, { recursive: true }); } catch (e) { /* 目录已存在 */ }

        if (!opts.noCache && fs.existsSync(cachePath) && fs.statSync(cachePath).size > 0) {
            return { path: cachePath, cached: true, engine: this.provider, costMs: Date.now() - t0, bytes: fs.statSync(cachePath).size };
        }

        const buf = this.provider === 'dashscope'
            ? await this.dashscopeSynthesize(c, text, voice, fmt, speed)
            : await this.openaiSpeechSynthesize(c, text, voice, fmt, speed);

        if (!buf || !buf.length) throw new Error(PROVIDER_META[this.provider]?.label + ' 返回空音频');
        fs.writeFileSync(cachePath, buf);
        return { path: cachePath, cached: false, engine: this.provider, costMs: Date.now() - t0, bytes: buf.length };
    }

    /* ---------- OpenAI 兼容：POST {base}/audio/speech ---------- */
    async openaiSpeechSynthesize(c, text, voice, fmt, speed) {
        const base = normalizeBase(c.baseUrl, 'API 地址');
        // 硅基流动要求 voice = "模型名:音色"；用户可能已经在设置里填了前缀，避免重复拼接
        let v = voice;
        if (this.provider === 'siliconflow' && c.model && !v.includes(':')) v = c.model + ':' + v;

        const body = {
            model: c.model || (this.provider === 'openai' ? 'gpt-4o-mini-tts' : ''),
            input: text,
            voice: v,
            response_format: fmt,
            speed: Math.min(4, Math.max(0.25, speed)),
        };
        return this.postJson(joinUrl(base, 'audio/speech'), body, c, { wantAudio: true });
    }

    /* ---------- 百炼 CosyVoice：POST {base}/api/v1/services/audio/tts/SpeechSynthesizer ----------
     * 官方文档要点（2026-11 核对）：
     *   · 请求体只有 model + input，合成参数（format/sample_rate/rate）都在 input 里，
     *     没有顶层 parameters —— 放错位置会被静默忽略。
     *   · 非流式响应 output.audio.data 为空，音频在 output.audio.url（24h 有效），需要自己下载。
     */
    async dashscopeSynthesize(c, text, voice, fmt, speed) {
        const base = normalizeBase(c.baseUrl, 'API 地址');
        const url = joinUrl(base, 'api/v1/services/audio/tts/SpeechSynthesizer');
        const body = {
            model: c.model || 'cosyvoice-v2',
            input: {
                text,
                voice,
                format: fmt,
                sample_rate: 22050,
                rate: Math.min(2, Math.max(0.5, speed)),
            },
        };
        const out = await this.postJson(url, body, c, { wantAudio: false });
        const audio = (out && out.output && out.output.audio) || {};
        if (audio.data) return Buffer.from(String(audio.data), 'base64');
        if (audio.url) {
            const hdrs = { 'User-Agent': 'CinemaVault/6.9' };
            const r = await this.request(audio.url, { method: 'GET', headers: hdrs }, c, { wantAudio: true });
            return r;
        }
        const msg = (out && (out.message || (out.output && out.output.message))) || '百炼未返回音频数据';
        throw new Error('百炼合成失败：' + msg);
    }

    /* ---------- HTTP 小工具（支持代理） ---------- */
    postJson(url, bodyObj, c, opt = {}) {
        const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
        const headers = {
            'Content-Type': 'application/json',
            'Content-Length': String(body.length),
            Authorization: 'Bearer ' + c.apiKey,
            'User-Agent': 'CinemaVault/6.9 OnlineTTS',
        };
        return this.request(url, { method: 'POST', headers, body }, c, opt);
    }

    /* 2026-11-29：代理不可用时自动直连重试。
     * 本机代理（如 127.0.0.1:7892）时开时关，配了但没起时所有在线合成都会
     * ECONNREFUSED，用户看到的是「连接被拒绝」却不知道问题在代理。
     * 这里先按代理打一次，失败且错误指向代理本身，就脱代理重试一次。 */
    async request(url, reqOpt, c, opt = {}) {
        try {
            return await this._requestOnce(url, reqOpt, c, opt, this.proxy);
        } catch (e) {
            const msg = String((e && e.message) || '');
            const code = (e && e.code) || '';
            const proxyDead = this.proxy && (code === 'ECONNREFUSED' || code === 'ETIMEDOUT'
                || code === 'ECONNRESET' || /代理/.test(msg));
            if (!proxyDead) throw e;
            const r = await this._requestOnce(url, reqOpt, c, opt, '');
            r.viaDirect = true;
            return r;
        }
    }

    _requestOnce(url, reqOpt, c, opt = {}, proxy) {
        return new Promise((resolve, reject) => {
            let u;
            try { u = new URL(url); } catch (e) { return reject(new Error('URL 无效：' + url)); }
            const isHttps = u.protocol === 'https:';
            const mod = isHttps ? https : http;

            let agent;
            if (proxy && isHttps) {
                try {
                    const { HttpsProxyAgent } = require('https-proxy-agent');
                    agent = new HttpsProxyAgent(proxy);
                } catch (e) { /* 代理构造失败则直连 */ }
            }

            let settled = false;
            const fail = (e) => { if (!settled) { settled = true; reject(e); } };
            const ok = (v) => { if (!settled) { settled = true; resolve(v); } };

            const req = mod.request({
                hostname: u.hostname,
                port: u.port || (isHttps ? 443 : 80),
                path: u.pathname + u.search,
                method: reqOpt.method,
                agent,
                timeout: c.timeoutMs,
                headers: reqOpt.headers,
            }, (res) => {
                const chunks = [];
                res.on('data', d => chunks.push(d));
                res.on('end', () => {
                    const buf = Buffer.concat(chunks);
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        return fail(this.httpError(res.statusCode, buf));
                    }
                    if (opt.wantAudio) return ok(buf);
                    try { return ok(JSON.parse(buf.toString('utf8'))); }
                    catch (e) { return ok(buf); }
                });
            });
            req.on('timeout', () => {
                req.destroy();
                const err = new Error('请求超时（' + c.timeoutMs + 'ms）：' + u.hostname);
                err.code = 'ETIMEDOUT';
                err.viaProxy = !!proxy;
                fail(err);
            });
            req.on('error', (e) => {
                const err = this.humanize(e, u.hostname);
                err.code = (e && e.code) || '';
                err.viaProxy = !!proxy;
                /* 目标是代理本身连不上时，把话说清楚（否则用户以为厂商服务挂了） */
                if (proxy && (e && e.code) === 'ECONNREFUSED') {
                    err.message = '本机代理 ' + proxy + ' 未运行（连接被拒绝）';
                }
                fail(err);
            });
            if (reqOpt.body) req.write(reqOpt.body);
            req.end();
        });
    }

    httpError(status, buf) {
        let msg = buf.toString('utf8').slice(0, 400);
        try {
            const j = JSON.parse(msg);
            const inner = j.error && (j.error.message || j.error.code);
            msg = inner || j.message || msg;
        } catch (e) { /* 非 JSON 原样 */ }
        if (status === 401 || status === 403) return new Error('鉴权失败（API Key 无效或无权限）：' + msg);
        if (status === 402) return new Error('账户额度不足：' + msg);
        if (status === 429) return new Error('触发限流，稍后再试：' + msg);
        if (status === 404) return new Error('接口不存在（检查 API 地址是否包含 /v1）：' + msg);
        return new Error('HTTP ' + status + '：' + msg);
    }

    humanize(e, host) {
        const code = (e && e.code) || '';
        if (code === 'ENOTFOUND') return new Error('域名解析失败：' + host);
        if (code === 'ECONNREFUSED') return new Error('连接被拒绝：' + host + '（服务未启动或端口不对）');
        if (code === 'ECONNRESET') return new Error('连接被重置：' + host + '（可在设置里配置代理）');
        if (code === 'ETIMEDOUT') return new Error('连接超时：' + host + '（国内直连可能需要代理）');
        return new Error((e && e.message) || '请求失败');
    }
}

/* ---------------- 对外工具 ---------------- */

function listProviders() {
    return Object.entries(PROVIDER_META).map(([id, m]) => ({
        id, label: m.label, kind: m.kind, hint: m.hint,
        builtinVoices: BUILTIN_VOICES[id] || [],
    }));
}

/**
 * 拉音色列表。三家有内置表；custom 尝试 GET {base}/audio/voices（OpenAI 兼容约定），
 * 拿不到就回空表，前端提示「该服务不支持音色枚举，请手动填写音色 ID」。
 */
async function fetchVoices(cfg, provider, opt = {}) {
    const on = (cfg && cfg.online) || {};
    const p = (on.providers || {})[provider] || {};
    /* 百炼下有两套互不兼容的音色：cosyvoice-v* 与 qwen-audio-*-tts。
     * model 与 voice 必须同族，选错接口直接报错 —— 所以按 model 前缀决定
     * 要不要保留内置 cosyvoice 表（qwen 系列只认本机配置里的 voiceList）。 */
    const modelLc = String(p.model || '').toLowerCase();
    let builtin = BUILTIN_VOICES[provider] || [];
    if (provider === 'dashscope' && modelLc && !modelLc.startsWith('cosyvoice')) {
        builtin = [];
    }
    /* 2026-11-29：允许在**本机配置**里放一份自定义音色表（provider.voiceList），
     * 与内置表合并后去重。用于「某家提供了一批只有本机账号才有的音色」的情况——
     * 这些 id 属于个人账号资产，不该硬编码进发布包，所以只读配置、不进代码。
     * 结构：[{ id, name, tag? }] 或 [{ voice_id, name }]。 */
    const local = Array.isArray(p.voiceList) ? p.voiceList : [];
    const localVoices = local.map((v) => ({
        id: String(v.id || v.voice_id || v.voice || ''),
        name: String(v.name || v.label || v.id || v.voice_id || ''),
        tag: String(v.tag || '本机'),
    })).filter((v) => v.id);
    const merged = builtin.slice();
    const seen = new Set(merged.map((v) => v.id));
    for (const v of localVoices) {
        if (seen.has(v.id)) continue;
        seen.add(v.id);
        merged.push(v);
    }

    if (provider === 'custom') {
        const base = String(p.baseUrl || '').trim();
        if (!base) return { voices: [], note: '请先填写 API 地址' };
        const engine = new OnlineTtsEngine(cfg, { provider, cacheDir: opt.cacheDir, proxy: opt.proxy });
        const c = { apiKey: String(p.apiKey || '').trim(), timeoutMs: 15000 };
        try {
            const out = await engine.request(joinUrl(normalizeBase(base, 'API 地址'), 'audio/voices'),
                { method: 'GET', headers: Object.assign({ 'User-Agent': 'CinemaVault/6.9' }, c.apiKey ? { Authorization: 'Bearer ' + c.apiKey } : {}) },
                c, { wantAudio: false });
            const arr = Array.isArray(out) ? out : (out && (out.data || out.voices || out.items)) || [];
            const voices = (Array.isArray(arr) ? arr : []).map(v => ({
                id: String(v.id || v.voice || v.name || ''),
                name: String(v.name || v.id || ''),
                tag: '自定义',
            })).filter(v => v.id);
            if (voices.length) return { voices, note: '' };
            return { voices: [], note: '该服务未返回音色列表，请手动填写音色 ID' };
        } catch (e) {
            return { voices: [], note: '无法读取音色列表（' + e.message + '），请手动填写音色 ID' };
        }
    }

    if (provider === 'siliconflow') {
        // 系统音色 + 用户自定义音色（GET /audio/voice/list）合并
        let extra = [];
        try {
            const engine = new OnlineTtsEngine(cfg, { provider, cacheDir: opt.cacheDir, proxy: opt.proxy });
            const c = { apiKey: String(p.apiKey || '').trim(), timeoutMs: 15000 };
            if (c.apiKey) {
                const out = await engine.request(joinUrl(normalizeBase(p.baseUrl, 'API 地址'), 'audio/voice/list'),
                    { method: 'GET', headers: { Authorization: 'Bearer ' + c.apiKey, 'User-Agent': 'CinemaVault/6.9' } },
                    c, { wantAudio: false });
                const arr = (out && (out.voices || out.data || out.result)) || [];
                extra = (Array.isArray(arr) ? arr : []).map(v => ({
                    id: String(v.uri || v.id || v.voice || ''),
                    name: String(v.name || v.id || v.uri || '自定义音色'),
                    tag: '我的音色',
                })).filter(v => v.id);
            }
        } catch (e) { /* 拉不到自定义音色不影响系统音色 */ }
        return { voices: merged.concat(extra), note: '' };
    }

    return { voices: merged, note: merged.length ? '' : '该提供商没有内置音色表，请手动填写' };
}

module.exports = { OnlineTtsEngine, listProviders, fetchVoices, BUILTIN_VOICES, PROVIDER_META };

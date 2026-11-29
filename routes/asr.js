/**
 * 在线 ASR 路由（2026-11-29）
 * ============================================================
 *   GET  /api/asr/config      脱敏配置 + 提供商目录
 *   POST /api/asr/config      保存（providers 深合并，Key 不回传）
 *   POST /api/asr/transcribe  { audio: base64, mime, engine?, language? } → { text }
 *   POST /api/asr/test        用 0.6s 静音探一次鉴权（不产生可用文本，只看通不通）
 */

const express = require('express');
const router = express.Router();
const asr = require('../utils/asr/online-asr');

router.get('/config', (req, res) => {
    try { res.json({ code: 0, data: asr.publicView() }); } catch (e) { fail(res, e); }
});

router.post('/config', (req, res) => {
    try {
        const b = req.body || {};
        const patch = {};
        for (const k of ['engine', 'language', 'timeoutMs']) {
            if (Object.prototype.hasOwnProperty.call(b, k)) patch[k] = b[k];
        }
        if (b.providers && typeof b.providers === 'object') patch.providers = b.providers;
        asr.write(patch);
        res.json({ code: 0, data: asr.publicView(), saved: Object.keys(patch) });
    } catch (e) { fail(res, e); }
});

/* 录音 base64 可能几 MB —— 单独放宽 body 上限（全局 json 限制是 100kb） */
router.post('/transcribe', express.json({ limit: '32mb' }), async (req, res) => {
    try {
        const b = req.body || {};
        const raw = String(b.audio || '');
        if (!raw) return res.json({ code: -1, msg: '没有收到录音数据' });
        const buf = Buffer.from(raw.replace(/^data:[^,]*,/, ''), 'base64');
        const r = await asr.transcribe(buf, b.mime || 'audio/webm', {
            engine: b.engine, language: b.language,
        });
        if (!r.text) return res.json({ code: -1, msg: '识别结果为空（没说清或引擎返回空）' });
        res.json({ code: 0, data: r });
    } catch (e) { fail(res, e); }
});

/* 自检：0.6 秒静音 WAV，能返回 2xx 就说明 Key 与地址可用 */
router.post('/test', async (req, res) => {
    try {
        const b = req.body || {};
        const wav = silentWav(0.6);
        const r = await asr.transcribe(wav, 'audio/wav', { engine: b.engine, language: b.language || 'zh' });
        res.json({ code: 0, data: { ok: true, costMs: r.costMs, text: r.text }, msg: '连接正常（静音样本已提交，识别结果：' + (r.text || '空') + '）' });
    } catch (e) { fail(res, e); }
});

/** 生成 16kHz / 单声道 / 16bit 静音 WAV */
function silentWav(seconds) {
    const sampleRate = 16000;
    const samples = Math.round(sampleRate * seconds);
    const dataSize = samples * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);          // PCM
    buf.writeUInt16LE(1, 22);          // mono
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    return buf;
}

function fail(res, e) {
    console.log('[ASR] 接口异常', e && e.message);
    return res.json({ code: -1, msg: String((e && e.message) || e).slice(0, 300) });
}

module.exports = router;

// ================================================================
// player-sr.js —— 播放器画质增强（v6.9.2 P2）
//   ① NVIDIA RTX VSR：驱动级超分，应用只负责「不挡路」+ 引导
//   ② 内置 Anime4K：把 MIT 授权的 GLSL 打包进应用，WebGL2 实时跑
//      · 效率：Restore CNN S（原生分辨率，线条增强）
//      · 质量：Restore CNN M → Upscale CNN x2 M（2× 超分）
//
// 依赖：
//   · #videoPlayer / #playerStage / #playerModal / #playerSrCanvas
//   · window.PlayerV2 在 onOpen/onClose 里回调本模块
// 依赖资源：public/shaders/anime4k/*.glsl（随包，无用户下载）
// ================================================================
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const LS_KEY = 'cv.player.sr';
    const SHADER_DIR = '/shaders/anime4k/';
    const FILES = {
        efficiency: 'Anime4K_Restore_CNN_S.glsl',
        qualityRestore: 'Anime4K_Restore_CNN_M.glsl',
        qualityUpscale: 'Anime4K_Upscale_CNN_x2_M.glsl',
    };
    const MODES = ['off', 'auto', 'efficiency', 'quality', 'vsr'];
    const MODE_LABEL = {
        off: '关闭',
        auto: '自动（推荐）',
        efficiency: '内置增强 · 效率',
        quality: '内置超分 · 质量（2×）',
        vsr: 'NVIDIA VSR（RTX）',
    };

    let els = null;
    let gl = null;
    let quadVao = null;
    let blitProgram = null;
    let videoTex = null;
    let videoTexW = 0;
    let videoTexH = 0;

    let activeMode = 'auto';       // 用户选的档位（持久化）
    let effective = 'off';         // 实际生效的档位
    let nvidia = false;
    let gpuName = '';
    let bound = false;

    let pipelineRunning = false;
    let rafId = 0;
    let generation = 0;
    let stages = [];               // 当前实例（含 per-size 纹理/FBO）
    const stageDefs = new Map();   // key(file|upscale) -> 编译好的 program
    const shaderCache = new Map(); // file -> glsl 文本

    let emaMs = 0;
    let slowNotified = false;
    let frames = 0;
    let hudOn = false;
    let autoDown = true;
    let hudTimer = 0;
    let slowSince = 0;
    let hudPrev = { t: 0, frames: 0 };
    const LS_HUD = 'cv.player.hud';
    const LS_AUTO = 'cv.player.srAutoDown';

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
    const notify = (title, body) => {
        if (typeof window.showNotification === 'function') window.showNotification(title, body || '');
    };

    // ------------------------------------------------------------
    // 基础设施
    // ------------------------------------------------------------
    const VERT = `#version 100
attribute vec4 aFramePosition;
varying vec2 vTexSamplingCoord;
void main() {
    gl_Position = aFramePosition;
    vTexSamplingCoord = aFramePosition.xy * 0.5 + 0.5;
}`;

    const BLIT_FRAG = `#version 100
precision highp float;
varying vec2 vTexSamplingCoord;
uniform sampler2D uTex;
void main() { gl_FragColor = texture2D(uTex, vTexSamplingCoord); }`;

    // Anime4K 的 upscale 最后一步是 2×2 子像素重排（pixel shuffle）。
    // 这里用 gl_FragCoord 自己算子像素，不复用第三方 AGPL 模板。
    const DEPTH_FRAG = `#version 100
precision highp float;
varying vec2 vTexSamplingCoord;
uniform vec2 uInputSize;
uniform sampler2D uFeatureSampler;
uniform sampler2D uOriginalSampler;
void main() {
    vec2 dst = floor(gl_FragCoord.xy);
    vec2 base = floor(dst * 0.5);
    vec2 sub = dst - base * 2.0;
    vec4 f = texture2D(uFeatureSampler, (base + 0.5) / uInputSize);
    float residual = f.r;
    if (sub.x > 0.5 && sub.y < 0.5) residual = f.g;
    else if (sub.x < 0.5 && sub.y > 0.5) residual = f.b;
    else if (sub.x > 0.5 && sub.y > 0.5) residual = f.a;
    vec4 original = texture2D(uOriginalSampler, vTexSamplingCoord);
    gl_FragColor = vec4(original.rgb + vec3(residual), original.a);
}`;

    const featureName = (i) => (i === 0 ? 'conv2d_tf' : 'conv2d_' + i + '_tf');

    function convFrag(inputName, body) {
        return `#version 100
precision highp float;
varying vec2 vTexSamplingCoord;
uniform sampler2D uTexSampler;
uniform vec2 uTexelSize;
#define ${inputName}_texOff(offset) texture2D(uTexSampler, vTexSamplingCoord + (offset) * uTexelSize)
${body}
void main() { gl_FragColor = hook(); }`;
    }

    function combineFrag(count, includeOriginal, body) {
        let binds = 'uniform vec2 uTexelSize;\n';
        for (let i = 0; i < count; i++) {
            binds += 'uniform sampler2D uFeature' + i + ';\n'
                + '#define ' + featureName(i) + '_pos vTexSamplingCoord\n'
                + '#define ' + featureName(i) + '_tex(position) texture2D(uFeature' + i + ', position)\n'
                + '#define ' + featureName(i) + '_texOff(offset) texture2D(uFeature' + i + ', vTexSamplingCoord + (offset) * uTexelSize)\n';
        }
        if (includeOriginal) {
            binds += 'uniform sampler2D uOriginalSampler;\n'
                + '#define MAIN_pos vTexSamplingCoord\n'
                + '#define MAIN_tex(position) texture2D(uOriginalSampler, position)\n'
                + '#define MAIN_texOff(offset) texture2D(uOriginalSampler, vTexSamplingCoord + (offset) * uTexelSize)\n';
        }
        return `#version 100
precision highp float;
varying vec2 vTexSamplingCoord;
${binds}
${body}
void main() { gl_FragColor = hook(); }`;
    }

    function parseBodies(src) {
        const parts = String(src || '').split(/^\/\/!DESC /m);
        parts.shift();
        return parts.map((sec) => {
            const lines = sec.split(/\r?\n/);
            lines.shift();
            return lines.filter((l) => !l.startsWith('//!')).join('\n').trim();
        }).filter(Boolean);
    }

    function compileShader(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(s) || 'shader compile failed';
            gl.deleteShader(s);
            throw new Error(log.slice(0, 180));
        }
        return s;
    }

    function makeProgram(fragSrc) {
        const vs = compileShader(gl.VERTEX_SHADER, VERT);
        const fs = compileShader(gl.FRAGMENT_SHADER, fragSrc);
        const p = gl.createProgram();
        gl.attachShader(p, vs);
        gl.attachShader(p, fs);
        gl.bindAttribLocation(p, 0, 'aFramePosition');
        gl.linkProgram(p);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
            const log = gl.getProgramInfoLog(p) || 'program link failed';
            gl.deleteProgram(p);
            throw new Error(log.slice(0, 180));
        }
        p._loc = new Map();
        return p;
    }

    function loc(p, name) {
        if (!p._loc.has(name)) p._loc.set(name, gl.getUniformLocation(p, name));
        return p._loc.get(name);
    }

    function initQuad() {
        quadVao = gl.createVertexArray();
        gl.bindVertexArray(quadVao);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
    }

    function drawQuad() {
        gl.bindVertexArray(quadVao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function makeTexture(w, h, videoTex) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        // 视频纹理在 uploadVideo() 里用 video 元素分配；这里只建对象
        if (!videoTex) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        }
        return t;
    }

    function makeFbo(tex) {
        const f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (st !== gl.FRAMEBUFFER_COMPLETE) {
            gl.deleteFramebuffer(f);
            throw new Error('framebuffer 不完整（' + st + '）');
        }
        return f;
    }

    async function loadShader(file) {
        if (!Object.values(FILES).includes(file)) throw new Error('不允许的 shader');
        if (shaderCache.has(file)) return shaderCache.get(file);
        const r = await fetch(SHADER_DIR + file, { cache: 'force-cache' });
        if (!r.ok) throw new Error('shader HTTP ' + r.status);
        const txt = await r.text();
        if (!txt || txt.indexOf('vec4 hook()') < 0) throw new Error('shader 内容异常');
        shaderCache.set(file, txt);
        return txt;
    }

    async function getStageDef(file, upscale) {
        const key = file + '|' + (upscale ? 'up' : 'same');
        if (stageDefs.has(key)) return stageDefs.get(key);
        const src = await loadShader(file);
        const bodies = parseBodies(src);
        const convCount = bodies.length - (upscale ? 2 : 1);
        if (convCount < 1 || !bodies[convCount]) throw new Error('shader 段落不完整');
        const conv = [];
        for (let i = 0; i < convCount; i++) {
            conv.push(makeProgram(convFrag(i === 0 ? 'MAIN' : featureName(i - 1), bodies[i])));
        }
        const combine = makeProgram(combineFrag(convCount, !upscale, bodies[convCount]));
        const depth = upscale ? makeProgram(DEPTH_FRAG) : null;
        const def = { file, upscale, convCount, conv, combine, depth };
        stageDefs.set(key, def);
        return def;
    }

    // ------------------------------------------------------------
    // 渲染管线
    // ------------------------------------------------------------
    function ensureGl() {
        if (gl) return true;
        els = els || cache();
        const canvas = els.canvas;
        if (!canvas) throw new Error('找不到画布');
        gl = canvas.getContext('webgl2', {
            alpha: false, antialias: false, depth: false, stencil: false,
            premultipliedAlpha: false, preserveDrawingBuffer: false,
        });
        if (!gl) throw new Error('当前内核不支持 WebGL2');
        if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
            throw new Error('显卡不支持半浮点渲染');
        }
        initQuad();
        blitProgram = makeProgram(BLIT_FRAG);
        gl.disable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        canvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            fail(new Error('GPU 上下文丢失'));
        });
        return true;
    }

    function disposeStageBuffers(st) {
        if (!st) return;
        const del = (t) => { if (t) gl.deleteTexture(t); };
        const delF = (f) => { if (f) gl.deleteFramebuffer(f); };
        (st.texs || []).forEach((t) => { del(t); });
        (st.fbos || []).forEach((f) => { delF(f); });
        del(st.combineTex); delF(st.combineFbo);
        del(st.outTex); delF(st.outFbo);
        st.texs = []; st.fbos = []; st.combineTex = null; st.combineFbo = null;
        st.outTex = null; st.outFbo = null; st.w = 0; st.h = 0;
    }

    function ensureStageBuffers(st, w, h) {
        if (st.w === w && st.h === h && st.outTex) return;
        disposeStageBuffers(st);
        st.w = w; st.h = h;
        const count = st.def.convCount;
        for (let i = 0; i < count; i++) {
            const t = makeTexture(w, h);
            st.texs.push(t);
            st.fbos.push(makeFbo(t));
        }
        if (st.def.upscale) {
            st.combineTex = makeTexture(w, h);
            st.combineFbo = makeFbo(st.combineTex);
            st.outW = w * 2; st.outH = h * 2;
        } else {
            st.outW = w; st.outH = h;
        }
        if (st.outW > gl.getParameter(gl.MAX_TEXTURE_SIZE) || st.outH > gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
            throw new Error('输出分辨率超过显卡上限');
        }
        st.outTex = makeTexture(st.outW, st.outH);
        st.outFbo = makeFbo(st.outTex);
    }

    function bindTarget(fbo, w, h) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, w, h);
    }

    function runStage(st, inputTex, w, h) {
        ensureStageBuffers(st, w, h);
        const def = st.def;

        for (let i = 0; i < def.convCount; i++) {
            const p = def.conv[i];
            bindTarget(st.fbos[i], w, h);
            gl.useProgram(p);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, i === 0 ? inputTex : st.texs[i - 1]);
            gl.uniform1i(loc(p, 'uTexSampler'), 0);
            gl.uniform2f(loc(p, 'uTexelSize'), 1 / w, 1 / h);
            drawQuad();
        }

        if (def.upscale) {
            bindTarget(st.combineFbo, w, h);
            gl.useProgram(def.combine);
            for (let i = 0; i < def.convCount; i++) {
                gl.activeTexture(gl.TEXTURE0 + i);
                gl.bindTexture(gl.TEXTURE_2D, st.texs[i]);
                gl.uniform1i(loc(def.combine, 'uFeature' + i), i);
            }
            gl.uniform2f(loc(def.combine, 'uTexelSize'), 1 / w, 1 / h);
            drawQuad();

            bindTarget(st.outFbo, st.outW, st.outH);
            gl.useProgram(def.depth);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, st.combineTex);
            gl.uniform1i(loc(def.depth, 'uFeatureSampler'), 0);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, inputTex);
            gl.uniform1i(loc(def.depth, 'uOriginalSampler'), 1);
            gl.uniform2f(loc(def.depth, 'uInputSize'), w, h);
            drawQuad();
        } else {
            bindTarget(st.outFbo, w, h);
            gl.useProgram(def.combine);
            for (let i = 0; i < def.convCount; i++) {
                gl.activeTexture(gl.TEXTURE0 + i);
                gl.bindTexture(gl.TEXTURE_2D, st.texs[i]);
                gl.uniform1i(loc(def.combine, 'uFeature' + i), i);
            }
            gl.activeTexture(gl.TEXTURE0 + def.convCount);
            gl.bindTexture(gl.TEXTURE_2D, inputTex);
            gl.uniform1i(loc(def.combine, 'uOriginalSampler'), def.convCount);
            gl.uniform2f(loc(def.combine, 'uTexelSize'), 1 / w, 1 / h);
            drawQuad();
        }
        return st.outTex;
    }

    function uploadVideo() {
        const v = els.video;
        if (!v || v.readyState < 2 || !v.videoWidth) return false;
        const w = v.videoWidth;
        const h = v.videoHeight;
        if (!videoTex || videoTexW !== w || videoTexH !== h) {
            if (videoTex) gl.deleteTexture(videoTex);
            videoTex = makeTexture(w, h, true);
            videoTexW = w;
            videoTexH = h;
        }
        gl.bindTexture(gl.TEXTURE_2D, videoTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        // 透明底的视频（部分动画 webm）透明区 RGB 可能是脏数据；预乘后变黑，避免彩边
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
        } catch (e) {
            throw new Error('这个源不允许像素读取（CORS）');
        }
        return true;
    }

    function blit(tex, w, h) {
        const canvas = els.canvas;
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, w, h);
        gl.useProgram(blitProgram);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(loc(blitProgram, 'uTex'), 0);
        drawQuad();
    }

    function renderOnce() {
        if (!ensureGl()) return false;
        if (!uploadVideo()) return false;
        let tex = videoTex;
        let w = videoTexW;
        let h = videoTexH;
        for (let i = 0; i < stages.length; i++) {
            const st = stages[i];
            tex = runStage(st, tex, w, h);
            w = st.outW;
            h = st.outH;
        }
        blit(tex, w, h);
        updateCues();
        return true;
    }

    function tick() {
        if (!pipelineRunning) return;
        const t0 = performance.now();
        try {
            if (renderOnce()) {
                if (!els.stage.classList.contains('sr-on')) els.stage.classList.add('sr-on');
                frames++;
            }
        } catch (e) {
            fail(e);
            return;
        }
        const ms = performance.now() - t0;
        emaMs = emaMs ? emaMs * 0.9 + ms * 0.1 : ms;
        if (!slowNotified && frames > 45 && emaMs > 55) {
            slowNotified = true;
            notify('画质增强偏慢', '当前档位约 ' + Math.round(emaMs) + 'ms/帧，可换「效率」档');
        }
        if (autoDown && effective === 'quality') {
            if (emaMs > 75) {
                if (!slowSince) slowSince = performance.now();
                else if (performance.now() - slowSince > 4000) {
                    slowSince = 0;
                    notify('已自动降到效率档', '质量档约 ' + Math.round(emaMs) + 'ms/帧');
                    applyMode('efficiency', true);
                    return;
                }
            } else {
                slowSince = 0;
            }
        }
        updateNote();
        lastFrameAt = Date.now();
    }

    function nextFrame() {
        if (!pipelineRunning) return;
        const v = els.video;
        if (v && typeof v.requestVideoFrameCallback === 'function') {
            v.requestVideoFrameCallback(() => {
                if (!pipelineRunning) return;
                /* v6.9.17：tick 必须包在 try 里。
                   以前这里直接 tick(); nextFrame(); —— tick 一旦抛异常（显存不足、
                   纹理尺寸非法、着色器在某个分辨率下编译失败），nextFrame 就不再被调用，
                   超分画面**永久冻结在最后一帧**，而视频本身还在播放：用户看到的就是
                   「播放到一半播放器无响应」。异常必须降级到关闭超分，而不是让循环死掉。 */
                try {
                    tick();
                } catch (e) {
                    fail(e instanceof Error ? e : new Error(String(e)));
                    return;
                }
                nextFrame();
            });
        } else {
            rafId = requestAnimationFrame(() => {
                if (!pipelineRunning) return;
                try {
                    tick();
                } catch (e) {
                    fail(e instanceof Error ? e : new Error(String(e)));
                    return;
                }
                nextFrame();
            });
        }
    }

    /* v6.9.17 · 心跳自愈。
       requestVideoFrameCallback 在硬解切换、seek 到未缓存区间、或 GPU 换适配器时
       可能**不再回调**（不是抛错，而是干脆不来了）。这时画面同样会冻住。
       这里每 3 秒看一眼：视频在播（currentTime 在前进）但已经 5 秒没收到帧回调，
       就重启一次循环；连续两次还不行就关掉超分并提示。 */
    let lastFrameAt = 0;
    let watchdog = null;
    let watchdogTries = 0;
    let lastVideoTime = 0;
    function startWatchdog() {
        stopWatchdog();
        lastFrameAt = Date.now();
        lastVideoTime = Number(els.video && els.video.currentTime) || 0;
        watchdog = setInterval(() => {
            if (!pipelineRunning) { stopWatchdog(); return; }
            const v = els.video;
            if (!v || v.paused || v.ended) { lastFrameAt = Date.now(); return; }
            const now = Date.now();
            const cur = Number(v.currentTime) || 0;
            const advancing = cur > lastVideoTime + 0.05;
            lastVideoTime = cur;
            if (!advancing) { lastFrameAt = now; return; }   // 视频没在走，不算卡住
            if (now - lastFrameAt < 5000) return;
            watchdogTries++;
            if (watchdogTries > 2) {
                stopWatchdog();
                fail(new Error('超分渲染卡住，已自动关闭'));
                return;
            }
            /* 重启循环：先停再起（generation 会自增，旧回调自行退出） */
            pipelineRunning = false;
            if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
            setTimeout(() => {
                if (!els || !els.video) return;
                pipelineRunning = true;
                lastFrameAt = Date.now();
                if (typeof window !== 'undefined' && window.showNotification) {
                    window.showNotification('画质增强已重启', '检测到渲染停住，已自动重新开始');
                }
                nextFrame();
            }, 60);
        }, 3000);
        if (watchdog.unref) watchdog.unref();
    }
    function stopWatchdog() {
        if (watchdog) { clearInterval(watchdog); watchdog = null; }
        watchdogTries = 0;
    }

    function startLoop() {
        if (pipelineRunning) return;
        pipelineRunning = true;
        slowNotified = false;
        frames = 0;
        emaMs = 0;
        lastFrameAt = Date.now();
        nextFrame();
        startWatchdog();
    }

    function stopPipeline() {
        generation++;
        pipelineRunning = false;
        stopWatchdog();
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (els && els.stage) {
            els.stage.classList.remove('sr-on');
            els.stage.classList.remove('sr-compare');
        }
        slowSince = 0;
        if (els && els.sub) { els.sub.style.display = 'none'; els.sub.textContent = ''; }
        stages.forEach((st) => disposeStageBuffers(st));
        stages = [];
        emaMs = 0;
        frames = 0;
    }

    function updateCues() {
        const box = els.sub;
        if (!box) return;
        const v = els.video;
        let text = '';
        try {
            for (let i = 0; i < v.textTracks.length; i++) {
                const tr = v.textTracks[i];
                if (tr.mode !== 'showing' || !tr.activeCues) continue;
                for (let j = 0; j < tr.activeCues.length; j++) {
                    const c = tr.activeCues[j];
                    if (c && c.text) text += (text ? '\n' : '') + c.text;
                }
            }
        } catch (e) { /* 忽略 */ }
        if (text) {
            box.textContent = text;
            box.style.display = 'block';
        } else {
            box.textContent = '';
            box.style.display = 'none';
        }
    }

    // ------------------------------------------------------------
    // 档位 / 失败处理
    // ------------------------------------------------------------
    function fail(e) {
        const msg = String((e && e.message) || e || '未知错误');
        stopPipeline();
        effective = 'off';
        if (els && els.modal) els.modal.classList.remove('sr-vsr');
        updateMenu();
        notify('画质增强已关闭', msg.slice(0, 90));
    }

    /** 等源视频元数据，避免在 videoWidth=0 / 4K 源上盲目分配 2× 纹理 */
    function ensureMeta() {
        return new Promise((resolve) => {
            const v = els && els.video;
            if (!v) { resolve(false); return; }
            if (v.readyState >= 1 && v.videoWidth) { resolve(true); return; }
            let done = false;
            let timer = 0;
            const cleanup = () => {
                v.removeEventListener('loadedmetadata', ok);
                v.removeEventListener('error', bad);
                if (timer) clearTimeout(timer);
            };
            const ok = () => { if (done) return; done = true; cleanup(); resolve(true); };
            const bad = () => { if (done) return; done = true; cleanup(); resolve(false); };
            v.addEventListener('loadedmetadata', ok, { once: true });
            v.addEventListener('error', bad, { once: true });
            timer = setTimeout(bad, 8000);
        });
    }

    async function startBuiltin(mode) {
        stopPipeline();
        const gen = ++generation;
        try {
            ensureGl();
            const hasMeta = await ensureMeta();
            if (gen !== generation) return;
            const srcW = els.video ? els.video.videoWidth : 0;
            if (hasMeta && srcW >= 2560) {
                effective = 'off';
                updateMenu();
                notify('画质增强已跳过', '片源宽 ' + srcW + 'px，4K 源再放大收益很低');
                return;
            }
            const specs = mode === 'quality'
                ? [[FILES.qualityRestore, false], [FILES.qualityUpscale, true]]
                : [[FILES.efficiency, false]];
            const built = [];
            for (let i = 0; i < specs.length; i++) {
                const def = await getStageDef(specs[i][0], specs[i][1]);
                if (gen !== generation) return;
                built.push({
                    def,
                    w: 0, h: 0, texs: [], fbos: [],
                    combineTex: null, combineFbo: null,
                    outTex: null, outFbo: null, outW: 0, outH: 0,
                });
            }
            if (gen !== generation) return;
            stages = built;
            effective = mode;
            updateMenu();
            startLoop();
            // 暂停状态下 rVFC 不会回调：补渲染一帧，避免开了增强却还是黑屏
            setTimeout(() => {
                if (pipelineRunning && frames === 0) {
                    try { tick(); } catch (e) { /* tick 内部会 fail */ }
                }
            }, 80);
        } catch (e) {
            if (gen !== generation) return;
            fail(e);
        }
    }

    function resolveMode(mode) {
        if (mode === 'auto') return nvidia ? 'vsr' : 'off';
        if (mode === 'vsr') return nvidia ? 'vsr' : 'off';
        return MODES.indexOf(mode) >= 0 ? mode : 'off';
    }

    async function applyMode(mode, persist) {
        if (MODES.indexOf(mode) < 0) mode = 'auto';
        activeMode = mode;
        if (persist) saveMode(mode);
        stopPipeline();
        if (els.modal) els.modal.classList.remove('sr-vsr');

        const eff = resolveMode(mode);
        if (eff === 'vsr') {
            effective = 'vsr';
            if (els.modal) els.modal.classList.add('sr-vsr');
            updateMenu();
            return;
        }
        if (eff === 'off') {
            effective = 'off';
            updateMenu();
            return;
        }
        await startBuiltin(eff);
    }

    // ------------------------------------------------------------
    // UI
    // ------------------------------------------------------------
    function cache() {
        if (els) return els;
        els = {
            modal: $('playerModal'),
            stage: $('playerStage'),
            video: $('videoPlayer'),
            canvas: $('playerSrCanvas'),
            sub: $('playerSrSub'),
            btn: $('playerSrBtn'),
            menu: $('playerSrMenu'),
            guide: $('playerSrGuide'),
            guideBody: $('playerSrGuideBody'),
            guideGpu: $('playerSrGuideGpu'),
            guideClose: $('playerSrGuideClose'),
            note: $('playerSrNote'),
            gpu: $('playerSrGpu'),
            hud: $('playerSrHud'),
            hudBtn: $('playerSrHudBtn'),
            autoBtn: $('playerSrAutoBtn'),
            autoCheck: $('playerSrAutoCheck'),
            compareBtn: $('playerSrCompareBtn'),
        };
        return els;
    }

    function loadMode() {
        try {
            const m = localStorage.getItem(LS_KEY);
            return MODES.indexOf(m) >= 0 ? m : 'auto';
        } catch (e) { return 'auto'; }
    }
    function saveMode(m) {
        try { localStorage.setItem(LS_KEY, m); } catch (e) { /* 忽略 */ }
    }

    function detectGpu() {
        try {
            const c = document.createElement('canvas');
            const g = c.getContext('webgl2') || c.getContext('webgl');
            if (!g) return '';
            const ext = g.getExtension('WEBGL_debug_renderer_info');
            const s = ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
            const lose = g.getExtension('WEBGL_lose_context');
            if (lose) lose.loseContext();
            return String(s || '');
        } catch (e) { return ''; }
    }

    function shortGpu() {
        const s = String(gpuName || '未知 GPU');
        return s.length > 64 ? s.slice(0, 61) + '…' : s;
    }

    function effectiveLabel() {
        if (effective === 'vsr') return 'NVIDIA VSR（驱动开启后生效）';
        if (effective === 'quality') return '内置超分 2×';
        if (effective === 'efficiency') return '内置增强';
        if (activeMode === 'vsr' || activeMode === 'auto') {
            return nvidia ? '关闭（VSR 待驱动生效）' : '关闭（未检测到 RTX）';
        }
        return '关闭';
    }

    function loadFlag(key, def) {
        try {
            const v = localStorage.getItem(key);
            return v == null ? def : v === '1';
        } catch (e) { return def; }
    }
    function saveFlag(key, v) {
        try { localStorage.setItem(key, v ? '1' : '0'); } catch (e) { /* 忽略 */ }
    }

    function hudModeLabel() {
        if (effective === 'vsr') return 'NVIDIA VSR（驱动）';
        if (effective === 'quality') return '内置超分 2×';
        if (effective === 'efficiency') return '内置增强';
        return '关闭';
    }

    function updateHud() {
        if (!hudOn || !els || !els.hud) return;
        const v = els.video;
        const now = performance.now();
        const q = (v && typeof v.getVideoPlaybackQuality === 'function') ? v.getVideoPlaybackQuality() : null;
        const total = q ? q.totalVideoFrames : 0;
        let fps = 0;
        if (hudPrev.t && now > hudPrev.t && total >= hudPrev.frames) {
            fps = (total - hudPrev.frames) * 1000 / (now - hudPrev.t);
        }
        hudPrev = { t: now, frames: total };
        const on = els.stage && els.stage.classList.contains('sr-on');
        const outW = on ? els.canvas.width : (v ? v.videoWidth : 0);
        const outH = on ? els.canvas.height : (v ? v.videoHeight : 0);
        let buf = 0;
        try {
            if (v && v.buffered && v.buffered.length) {
                buf = Math.max(0, v.buffered.end(v.buffered.length - 1) - v.currentTime);
            }
        } catch (e) { /* 忽略 */ }
        const lines = [
            '源  ' + ((v && v.videoWidth) || '?') + '×' + ((v && v.videoHeight) || '?') + '  →  ' + (outW || '?') + '×' + (outH || '?'),
            '模式 ' + hudModeLabel() + (pipelineRunning && emaMs ? '  ' + (emaMs < 10 ? emaMs.toFixed(1) : Math.round(emaMs)) + 'ms/帧' : ''),
            '视频 ' + (fps ? fps.toFixed(1) : '—') + ' fps · 丢帧 ' + (q ? q.droppedVideoFrames : '—'),
            '缓冲 ' + (buf ? buf.toFixed(1) + 's' : '—') + ' · ' + ((v && v.paused) ? '暂停' : '播放中'),
            'GPU ' + shortGpu(),
        ];
        els.hud.textContent = lines.join('\n');
    }

    function startHud() {
        if (hudTimer) return;
        hudPrev = { t: 0, frames: 0 };
        updateHud();
        hudTimer = setInterval(updateHud, 700);
    }
    function stopHud() {
        if (hudTimer) clearInterval(hudTimer);
        hudTimer = 0;
    }
    function applyHud() {
        if (els && els.hud) els.hud.hidden = !hudOn;
        if (hudOn) startHud(); else stopHud();
        updateMenu();
    }
    function toggleHud() {
        hudOn = !hudOn;
        saveFlag(LS_HUD, hudOn);
        applyHud();
    }

    function setCompare(on) {
        if (!els || !els.stage) return;
        const usable = effective === 'efficiency' || effective === 'quality';
        els.stage.classList.toggle('sr-compare', !!on && usable);
    }

    function toggleAutoDown() {
        autoDown = !autoDown;
        saveFlag(LS_AUTO, autoDown);
        updateMenu();
    }

    function updateNote() {
        if (!els || !els.note) return;
        let txt = 'GPU：' + shortGpu() + ' · 当前：' + effectiveLabel();
        if (pipelineRunning && emaMs) txt += ' · ' + (emaMs < 10 ? emaMs.toFixed(1) : Math.round(emaMs)) + 'ms/帧';
        els.note.textContent = txt;
    }

    function updateMenu() {
        if (!els) return;
        if (els.menu) {
            els.menu.querySelectorAll('[data-sr]').forEach((b) => {
                b.classList.toggle('active', b.getAttribute('data-sr') === activeMode);
            });
        }
        if (els.btn) els.btn.classList.toggle('on', effective !== 'off');
        if (els.compareBtn) els.compareBtn.disabled = !(effective === 'efficiency' || effective === 'quality');
        if (els.autoCheck) els.autoCheck.classList.toggle('on', autoDown);
        if (els.hudBtn) els.hudBtn.classList.toggle('active', hudOn);
        if (els.gpu) els.gpu.textContent = shortGpu();
        updateNote();
    }

    function openMenu() {
        if (!els.menu) return;
        updateMenu();
        els.menu.hidden = false;
    }
    function closeMenu() {
        if (els.menu) els.menu.hidden = true;
    }

    function openGuide() {
        if (!els.guide) return;
        if (els.guideGpu) els.guideGpu.textContent = shortGpu();
        if (els.guideBody) {
            els.guideBody.innerHTML = nvidia
                ? '<p class="sr-guide-ok">已检测到 NVIDIA 显卡。按下面三步开启，应用内无需再设置。</p>'
                : '<p class="sr-guide-warn">没有检测到 NVIDIA RTX 显卡。VSR 不会生效，建议改用「内置增强 / 内置超分」。</p>';
        }
        els.guide.hidden = false;
    }
    function closeGuide() {
        if (els.guide) els.guide.hidden = true;
    }

    function bind() {
        if (bound) return;
        cache();
        if (!els || !els.modal) return;
        bound = true;

        if (els.btn) {
            els.btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (els.menu && els.menu.hidden) openMenu(); else closeMenu();
            });
        }
        if (els.menu) {
            els.menu.addEventListener('click', (e) => {
                const b = e.target.closest('[data-sr]');
                if (b) {
                    applyMode(b.getAttribute('data-sr'), true);
                    closeMenu();
                    return;
                }
                if (e.target.closest('#playerSrGuideBtn')) {
                    closeMenu();
                    openGuide();
                }
            });
        }
        if (els.guideClose) els.guideClose.addEventListener('click', closeGuide);
        if (els.guide) els.guide.addEventListener('click', (e) => { if (e.target === els.guide) closeGuide(); });

        if (els.hudBtn) els.hudBtn.addEventListener('click', () => { toggleHud(); closeMenu(); });
        if (els.autoBtn) els.autoBtn.addEventListener('click', () => { toggleAutoDown(); });
        if (els.compareBtn) {
            const down = (e) => { e.preventDefault(); setCompare(true); };
            const up = () => setCompare(false);
            els.compareBtn.addEventListener('pointerdown', down);
            els.compareBtn.addEventListener('pointerup', up);
            els.compareBtn.addEventListener('pointerleave', up);
            els.compareBtn.addEventListener('pointercancel', up);
            window.addEventListener('pointerup', up);
        }

        document.addEventListener('click', (e) => {
            if (!els.menu || els.menu.hidden) return;
            if (e.target.closest('#playerSrMenu, #playerSrBtn')) return;
            closeMenu();
        });
    }

    // ------------------------------------------------------------
    // 生命周期（由 PlayerV2 调用）
    // ------------------------------------------------------------
    function onOpen() {
        cache();
        bind();
        if (!gpuName) {
            gpuName = detectGpu();
            nvidia = /(nvidia|geforce|rtx)/i.test(gpuName);
        }
        hudOn = loadFlag(LS_HUD, false);
        autoDown = loadFlag(LS_AUTO, true);
        applyHud();
        updateMenu();
        const stored = loadMode();
        applyMode(stored, false);
    }

    function onClose() {
        stopPipeline();
        stopHud();
        setCompare(false);
        if (els && els.hud) els.hud.hidden = true;
        closeMenu();
        closeGuide();
        if (els && els.modal) els.modal.classList.remove('sr-vsr');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }

    window.PlayerSR = {
        onOpen,
        onClose,
        setMode: (m) => applyMode(m, true),
        getMode: () => activeMode,
        getEffective: () => effective,
        openGuide,
        _debug: {
            renderOnce: () => { try { return renderOnce(); } catch (e) { return String(e.message || e); } },
            stats: () => ({ effective, activeMode, gpu: gpuName, nvidia, ms: emaMs, stages: stages.length }),
        },
    };
})();

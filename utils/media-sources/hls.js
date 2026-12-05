/**
 * utils/media-sources/hls.js —— m3u8 播放列表的纯函数层
 * ------------------------------------------------------------------
 * 从 routes/media-source.js 抽出来的原因：这两个函数不依赖 Express / engine / 磁盘，
 * 是纯字符串变换，可以直接被单元测试 require，不需要起服务、不需要 vm 沙箱。
 *
 *   rewriteHlsPlaylist(text, baseUrl, token)  把分片/子列表/KEY 地址改写成同源代理
 *   looksLikeM3u8(text)                      判断响应体是不是真的播放列表
 *
 * 安全：输出的是播放列表文本，不是 HTML；URL 全程百分号编码并额外转义双引号，
 *      避免上游字符闭合 URI 属性造成注入。
 */
'use strict';

/** m3u8：把分片和 KEY/MAP 的地址全部改写成走 /seg 的同源地址 */
function rewriteHlsPlaylist(text, baseUrl, token) {
    /* 上游有时会在开头带 UTF-8 BOM，导致首行变成 "﻿#EXTM3U"，
       播放器判定「不是播放列表」直接失败。统一剥掉。 */
    const src = String(text || '').replace(/^\uFEFF/, '');
    const abs = (line) => {
        try { return new URL(line, baseUrl).href; } catch (e) { return line; }
    };
    const proxied = (absUrl) => {
        const enc = encodeURIComponent(String(absUrl)).replace(/"/g, '%22');
        /* ★ 子播放列表走 /stream（会继续改写里面的分片地址）；分片/密钥走 /seg。
         *   早先一律走 /seg，导致二级 m3u8 里的相对 .ts 被 hls.js 解析成
         *   /<hash>.ts（404），表现为播放器一直转圈。 */
        const ep = /\.m3u8(?:$|[?#])/i.test(String(absUrl))
            ? '/api/media-source/stream'
            : '/api/media-source/seg';
        return ep + '?token=' + encodeURIComponent(String(token || '')) + '&u=' + enc;
    };
    return src.split(/\r?\n/).map((line) => {
        const t = line.trim();
        if (!t) return line;
        if (t.startsWith('#')) {
            // #EXT-X-KEY / #EXT-X-MAP / #EXT-X-SESSION-KEY / #EXT-X-MEDIA 里的 URI 属性
            return t.replace(/URI=(["'])([^"']+)\1/g,
                (m, q, uri) => 'URI=' + q + proxied(abs(uri)) + q);
        }
        return proxied(abs(t));
    }).join('\n');
}

/** 判断响应体是不是 m3u8 播放列表：去 BOM 后必须以 #EXTM3U 开头。
 *  上游被 WAF 拦时会回 HTML 错误页、回 XML/RSS，这时若照常改写，
 *  播放器会拿到一份「看起来像列表」的垃圾，表现为一直转圈且无报错。 */
function looksLikeM3u8(text) {
    const head = String(text || '').replace(/^\uFEFF/, '').trimStart();
    return head.startsWith('#EXTM3U');
}

module.exports = { rewriteHlsPlaylist, looksLikeM3u8 };

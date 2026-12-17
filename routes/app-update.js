/**
 * routes/app-update.js
 *
 * 2026-12-17 起：APK 与桌面端完全剥离 ——
 *   - 桌面端 EXE payload 不再携带 android-dist / android-version.json；
 *   - 安卓端只走 GitHub 公网更新（android-v* Release + android-version-public.json）。
 *
 * 本路由保留只做两件事：
 *   1) 给旧版客户端（记录过 /api/app/android-version 的 WebView 壳与旧 APK）一个明确答复，
 *      告诉它通道已迁到 GitHub，而不是含糊的 404 / 空版本号；
 *   2) 挂载扫码配对的 /api/app/pair-* 子路由。
 */
const express = require('express');
const router = express.Router();

const RELEASE_PAGE_URL = 'https://github.com/INORIergai/local-acgn-app/releases';
const PUBLIC_VERSION_URL = 'https://api.github.com/repos/INORIergai/local-acgn-app/contents/android-version-public.json?ref=main';

router.get('/android-version', (req, res) => {
    res.json({
        success: true,
        updateChannel: 'github',
        releasePageUrl: RELEASE_PAGE_URL,
        publicVersionUrl: PUBLIC_VERSION_URL,
        version: null,
        versionCode: 0,
        apkUrl: null,
        fileName: null,
        apkAvailable: false,
        apkExact: false,
        apkSize: 0,
        fileSize: 0,
        apkSha256: '',
        signerSha256: null,
        minSdk: null,
        changelog: '',
        publishedAt: null,
        versionSource: 'channel-moved',
        error: '安卓端已改为 GitHub 独立发布（android-v* Release），电脑端不再托管安装包'
    });
});

router.get('/download/android-apk', (req, res) => {
    res.status(410).json({
        error: '电脑端不再托管安卓安装包',
        updateChannel: 'github',
        releasePageUrl: RELEASE_PAGE_URL
    });
});

/* 手机扫码配对：独立路由（签发 / 兑换 / 配对码仓库） */
router.use(require('./pair-code'));
router.use(require('./pair-claim'));

module.exports = router;

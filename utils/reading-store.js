/**
 * 在线阅读进度 + 章节持久缓存（v6.9.5）
 * ------------------------------------------------------------------
 * 表由 utils/db.js 的 migrate() 建立（reading_positions / online_chapter_cache）。
 * 这里只做读写，不再建表。
 *
 * 身份约定：一本在线书 = (adapter, bookUrl)，bookUrl 是源站详情页地址，
 * 天然带域名，不需要额外拼 key，也不会和本地库的 movieId 撞。
 *
 * 缓存策略：正文 7 天过期；行数上限 3000，超出按最旧淘汰。
 */
'use strict';

const crypto = require('node:crypto');
const { db } = require('./db');

const CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX_ROWS = 3000;

/* ---------------- 阅读进度 ---------------- */

function savePosition(p) {
    const row = {
        adapter: String(p.adapter || ''),
        bookUrl: String(p.bookUrl || ''),
        bookName: String(p.bookName || '').slice(0, 200),
        cover: String(p.cover || '').slice(0, 600),
        kind: p.kind === 'manga' ? 'manga' : 'novel',
        chapterIndex: Math.max(0, Number(p.chapterIndex) || 0),
        chapterName: String(p.chapterName || '').slice(0, 200),
        chapterUrl: String(p.chapterUrl || '').slice(0, 600),
        fraction: Math.min(1, Math.max(0, Number(p.fraction) || 0)),
        paragraph: Math.max(0, Number(p.paragraph) || 0),
        textOffset: Math.max(0, Number(p.textOffset) || 0),
        totalChapters: Math.max(0, Number(p.totalChapters) || 0),
        updatedAt: Date.now(),
    };
    if (!row.adapter || !row.bookUrl) return null;
    db.prepare(`
      INSERT INTO reading_positions (adapter, bookUrl, bookName, cover, kind, chapterIndex,
        chapterName, chapterUrl, fraction, paragraph, textOffset, totalChapters, updatedAt)
      VALUES (@adapter, @bookUrl, @bookName, @cover, @kind, @chapterIndex,
        @chapterName, @chapterUrl, @fraction, @paragraph, @textOffset, @totalChapters, @updatedAt)
      ON CONFLICT(adapter, bookUrl) DO UPDATE SET
        bookName=excluded.bookName, cover=excluded.cover, kind=excluded.kind,
        chapterIndex=excluded.chapterIndex, chapterName=excluded.chapterName,
        chapterUrl=excluded.chapterUrl, fraction=excluded.fraction,
        paragraph=excluded.paragraph, textOffset=excluded.textOffset,
        totalChapters=excluded.totalChapters, updatedAt=excluded.updatedAt
    `).run(row);
    return row;
}

function getPosition(adapter, bookUrl) {
    return db.prepare('SELECT * FROM reading_positions WHERE adapter = ? AND bookUrl = ?')
        .get(String(adapter || ''), String(bookUrl || '')) || null;
}

function listPositions(limit = 30) {
    return db.prepare('SELECT * FROM reading_positions ORDER BY updatedAt DESC LIMIT ?')
        .all(Math.min(200, Math.max(1, Number(limit) || 30)));
}

function deletePosition(adapter, bookUrl) {
    db.prepare('DELETE FROM reading_positions WHERE adapter = ? AND bookUrl = ?')
        .run(String(adapter || ''), String(bookUrl || ''));
}

/* ---------------- 章节正文缓存 ---------------- */

function hashOf(text) {
    return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function getChapter(adapter, chapterUrl) {
    const row = db.prepare('SELECT * FROM online_chapter_cache WHERE adapter = ? AND chapterUrl = ?')
        .get(String(adapter || ''), String(chapterUrl || ''));
    if (!row) return null;
    if (Date.now() - (row.fetchedAt || 0) > CACHE_TTL) return null;
    return row;
}

function putChapter(adapter, chapterUrl, payload) {
    const content = String(payload.content || '');
    if (!content) return null;
    const row = {
        adapter: String(adapter || ''),
        chapterUrl: String(chapterUrl || ''),
        kind: payload.kind === 'manga' ? 'manga' : 'novel',
        title: String(payload.title || '').slice(0, 300),
        content,
        chars: Number(payload.chars) || content.length,
        contentHash: hashOf(content),
        fetchedAt: Date.now(),
    };
    if (!row.adapter || !row.chapterUrl) return null;
    db.prepare(`
      INSERT INTO online_chapter_cache (adapter, chapterUrl, kind, title, content, chars, contentHash, fetchedAt)
      VALUES (@adapter, @chapterUrl, @kind, @title, @content, @chars, @contentHash, @fetchedAt)
      ON CONFLICT(adapter, chapterUrl) DO UPDATE SET
        kind=excluded.kind, title=excluded.title, content=excluded.content,
        chars=excluded.chars, contentHash=excluded.contentHash, fetchedAt=excluded.fetchedAt
    `).run(row);
    pruneIfNeeded();
    return row;
}

function pruneIfNeeded() {
    const n = db.prepare('SELECT COUNT(*) AS n FROM online_chapter_cache').get();
    if (!n || n.n <= CACHE_MAX_ROWS) return;
    const over = n.n - CACHE_MAX_ROWS;
    db.prepare(`DELETE FROM online_chapter_cache WHERE rowid IN (
      SELECT rowid FROM online_chapter_cache ORDER BY fetchedAt ASC LIMIT ?
    )`).run(over);
}

function clearChapterCache(adapter) {
    if (adapter) db.prepare('DELETE FROM online_chapter_cache WHERE adapter = ?').run(String(adapter));
    else db.prepare('DELETE FROM online_chapter_cache').run();
}

function cacheStats() {
    const a = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(chars),0) AS chars FROM online_chapter_cache').get();
    const b = db.prepare('SELECT COUNT(*) AS n FROM reading_positions').get();
    return { chapters: a.n, chars: a.chars, positions: b.n };
}

module.exports = {
    savePosition, getPosition, listPositions, deletePosition,
    getChapter, putChapter, clearChapterCache, cacheStats,
    CACHE_TTL,
};

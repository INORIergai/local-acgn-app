-- ================================================================
-- 在线阅读（在线书 / 网文）服务端进度 + 章节持久缓存（v6.9.5）
-- 由 utils/reading-store.js 在首次使用时执行；语句全部幂等。
-- ================================================================

CREATE TABLE IF NOT EXISTS reading_positions (
  adapter       TEXT    NOT NULL,
  bookUrl       TEXT    NOT NULL,
  bookName      TEXT    DEFAULT '',
  cover         TEXT    DEFAULT '',
  kind          TEXT    DEFAULT 'novel',
  chapterIndex  INTEGER DEFAULT 0,
  chapterName   TEXT    DEFAULT '',
  chapterUrl    TEXT    DEFAULT '',
  fraction      REAL    DEFAULT 0,
  paragraph     INTEGER DEFAULT 0,
  textOffset    INTEGER DEFAULT 0,
  totalChapters INTEGER DEFAULT 0,
  updatedAt     INTEGER DEFAULT 0,
  PRIMARY KEY (adapter, bookUrl)
);

CREATE INDEX IF NOT EXISTS idx_reading_positions_updated ON reading_positions(updatedAt DESC);

CREATE TABLE IF NOT EXISTS online_chapter_cache (
  adapter     TEXT    NOT NULL,
  chapterUrl  TEXT    NOT NULL,
  kind        TEXT    DEFAULT 'novel',
  title       TEXT    DEFAULT '',
  content     TEXT    DEFAULT '',
  chars       INTEGER DEFAULT 0,
  contentHash TEXT    DEFAULT '',
  fetchedAt   INTEGER DEFAULT 0,
  PRIMARY KEY (adapter, chapterUrl)
);

CREATE INDEX IF NOT EXISTS idx_online_chapter_fetched ON online_chapter_cache(fetchedAt DESC);

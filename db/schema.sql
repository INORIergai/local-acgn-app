-- ============================================================
-- local-movie-library 完整建库脚本
-- db.js 启动时检测到空库（无 movies 表）会自动执行本文件，
-- 新环境 / 换机部署不再依赖手工拷贝 db/movie.db。
-- 表结构以现有线上库为准，新增表一并放在这里。
-- ============================================================

CREATE TABLE IF NOT EXISTS movies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filePath TEXT UNIQUE NOT NULL,
  fileName TEXT NOT NULL,
  avid TEXT,
  cleanName TEXT,
  fileSize INTEGER,
  duration REAL,
  width INTEGER,
  height INTEGER,
  tmdbId INTEGER,
  title TEXT,
  originalTitle TEXT,
  overview TEXT,
  releaseDate TEXT,
  posterPath TEXT,
  localPosterPath TEXT,
  country TEXT,
  genres TEXT,
  producer TEXT,
  publisher TEXT,
  serial TEXT,
  director TEXT,
  score REAL,
  source TEXT,
  lastScanTime INTEGER,
  playCount INTEGER DEFAULT 0,
  lastPlayTime INTEGER DEFAULT 0,
  favorite INTEGER DEFAULT 0,
  rating REAL DEFAULT 0,
  note TEXT DEFAULT "",
  hotScore REAL DEFAULT 0,
  watched INTEGER DEFAULT 0,
  addedTime INTEGER DEFAULT 0,
  type TEXT DEFAULT "jav"
);

CREATE TABLE IF NOT EXISTS actresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  originalName TEXT,
  avatar TEXT,
  gender TEXT DEFAULT 'female',
  birthday TEXT,
  height INTEGER,
  bust TEXT,
  waist TEXT,
  hip TEXT,
  cup TEXT,
  favorite INTEGER DEFAULT 0,
  movieCount INTEGER DEFAULT 0,
  followed INTEGER DEFAULT 0,
  debutDate TEXT DEFAULT "",
  bloodType TEXT DEFAULT "",
  hobby TEXT DEFAULT ""
);

CREATE TABLE IF NOT EXISTS actress_alias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actressId INTEGER NOT NULL,
  aliasName TEXT UNIQUE NOT NULL,
  FOREIGN KEY(actressId) REFERENCES actresses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS movie_actress (
  movieId INTEGER NOT NULL,
  actressId INTEGER NOT NULL,
  PRIMARY KEY(movieId, actressId),
  FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE,
  FOREIGN KEY(actressId) REFERENCES actresses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  category TEXT DEFAULT 'genre',
  movieCount INTEGER DEFAULT 0,
  hotScore REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tag_alias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tagId INTEGER NOT NULL,
  aliasName TEXT UNIQUE NOT NULL,
  FOREIGN KEY(tagId) REFERENCES tags(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS movie_tag (
  movieId INTEGER NOT NULL,
  tagId INTEGER NOT NULL,
  PRIMARY KEY(movieId, tagId),
  FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE,
  FOREIGN KEY(tagId) REFERENCES tags(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS watch_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  movieId INTEGER NOT NULL,
  playTime INTEGER NOT NULL,
  duration REAL DEFAULT 0,
  FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reading_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  movieId INTEGER NOT NULL,
  type TEXT DEFAULT 'comic',
  duration INTEGER DEFAULT 0,
  readDate INTEGER DEFAULT 0,
  FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS search_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword TEXT NOT NULL,
  searchTime INTEGER NOT NULL,
  resultCount INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  createdAt INTEGER DEFAULT 0,
  movieCount INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS playlist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  playlistId INTEGER NOT NULL,
  movieId INTEGER NOT NULL,
  sortOrder INTEGER DEFAULT 0,
  addedAt INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT DEFAULT 'info',
  title TEXT NOT NULL,
  content TEXT,
  url TEXT,
  read INTEGER DEFAULT 0,
  createdAt INTEGER DEFAULT 0,
  cover TEXT DEFAULT "",
  extra TEXT DEFAULT ""
);

-- ============ 新增：播放进度（续播） ============
CREATE TABLE IF NOT EXISTS playback_progress (
  movieId INTEGER PRIMARY KEY,
  position REAL DEFAULT 0,
  duration REAL DEFAULT 0,
  updatedAt INTEGER DEFAULT 0,
  FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
);

-- ============ 在线观看历史（站点解析播放，区别于本地影片 watch_history） ============
CREATE TABLE IF NOT EXISTS online_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sourceId TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT DEFAULT '',
  episode TEXT DEFAULT '',
  sourceName TEXT DEFAULT '',
  workUrl TEXT DEFAULT '',
  episodes TEXT DEFAULT '[]',
  episodeIndex INTEGER DEFAULT 0,
  kind TEXT DEFAULT '',
  position REAL DEFAULT 0,
  duration REAL DEFAULT 0,
  completed INTEGER DEFAULT 0,
  watchedAt INTEGER DEFAULT 0,
  updatedAt INTEGER DEFAULT 0,
  UNIQUE(sourceId, url)
);
CREATE INDEX IF NOT EXISTS idx_online_history_updated ON online_history(updatedAt DESC);
CREATE INDEX IF NOT EXISTS idx_online_history_work ON online_history(sourceId, workUrl);
-- 清空时间戳：拒绝清空前发出、清空后才到达的旧写入，避免“清空后记录复活”。
CREATE TABLE IF NOT EXISTS online_history_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- ============ 新增：刮削失败记录（供一键重刮） ============
CREATE TABLE IF NOT EXISTS scrape_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filePath TEXT UNIQUE NOT NULL,
  movieId INTEGER,
  type TEXT DEFAULT 'jav',
  reason TEXT DEFAULT '',
  failedAt INTEGER DEFAULT 0,
  retryCount INTEGER DEFAULT 0
);

-- ============ 索引 ============
CREATE INDEX IF NOT EXISTS idx_movie_filepath ON movies(filePath);
CREATE INDEX IF NOT EXISTS idx_movie_favorite ON movies(favorite);
CREATE INDEX IF NOT EXISTS idx_movie_avid ON movies(avid);
CREATE INDEX IF NOT EXISTS idx_actress_name ON actresses(name);
CREATE INDEX IF NOT EXISTS idx_movie_hotscore ON movies(hotScore DESC);
CREATE INDEX IF NOT EXISTS idx_movie_playcount ON movies(playCount DESC);
CREATE INDEX IF NOT EXISTS idx_movie_lastplay ON movies(lastPlayTime DESC);
CREATE INDEX IF NOT EXISTS idx_movie_watched ON movies(watched);
CREATE INDEX IF NOT EXISTS idx_movie_added ON movies(addedTime DESC);
CREATE INDEX IF NOT EXISTS idx_movie_release ON movies(releaseDate DESC);
CREATE INDEX IF NOT EXISTS idx_watch_history_movie ON watch_history(movieId);
CREATE INDEX IF NOT EXISTS idx_watch_history_time ON watch_history(playTime DESC);
CREATE INDEX IF NOT EXISTS idx_playlist_items_pl ON playlist_items(playlistId);
CREATE INDEX IF NOT EXISTS idx_playlist_items_movie ON playlist_items(movieId);
CREATE INDEX IF NOT EXISTS idx_reading_history_movie ON reading_history(movieId);
CREATE INDEX IF NOT EXISTS idx_reading_history_date ON reading_history(readDate);

-- ============ AI 记忆引擎（v3.0-c/d：Alife 式分层记忆） ============
-- 会话消息：永久唯一会话落库，summarized=1 表示已折叠进摘要（可溯源不删除）
CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sessionId TEXT NOT NULL DEFAULT 'main',
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  summarized INTEGER DEFAULT 0,
  createdAt INTEGER DEFAULT (strftime('%s','now'))
);
-- 分层摘要：L1 近期摘要 / L2 浓缩记忆，fromMsgId~toMsgId 标记覆盖的消息区间
CREATE TABLE IF NOT EXISTS ai_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sessionId TEXT NOT NULL DEFAULT 'main',
  level INTEGER NOT NULL DEFAULT 1,
  content TEXT NOT NULL,
  fromMsgId INTEGER,
  toMsgId INTEGER,
  createdAt INTEGER DEFAULT (strftime('%s','now'))
);
-- 长期记忆：自动提取 + 手动维护，重要度加权注入，命中计数
CREATE TABLE IF NOT EXISTS ai_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT DEFAULT 'preference',
  content TEXT NOT NULL,
  importance REAL DEFAULT 0.5,
  hitCount INTEGER DEFAULT 0,
  source TEXT,
  createdAt INTEGER DEFAULT (strftime('%s','now')),
  updatedAt INTEGER DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_session ON ai_messages(sessionId, id);
CREATE INDEX IF NOT EXISTS idx_ai_summaries_session ON ai_summaries(sessionId, level);

-- ========== round173 · 追番数据地基（series / seasons / episodes / follows / episode_progress） ==========
-- 设计铁律：不 ALTER movies 加列（FTS5 外部内容表历史事故）；关联走 episodes.movieId。
CREATE TABLE IF NOT EXISTS series (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  originalTitle TEXT DEFAULT '',
  provider      TEXT DEFAULT '',
  providerId    TEXT DEFAULT '',
  type          TEXT DEFAULT 'cartoon',
  overview      TEXT DEFAULT '',
  posterPath    TEXT DEFAULT '',
  airDate       TEXT DEFAULT '',
  status        TEXT DEFAULT 'ongoing',
  episodeCount  INTEGER DEFAULT 0,
  createdAt     INTEGER DEFAULT 0,
  updatedAt     INTEGER DEFAULT 0,
  UNIQUE(provider, providerId)
);
CREATE TABLE IF NOT EXISTS seasons (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  seriesId   INTEGER NOT NULL,
  seasonNo   INTEGER NOT NULL DEFAULT 1,
  title      TEXT DEFAULT '',
  posterPath TEXT DEFAULT '',
  FOREIGN KEY(seriesId) REFERENCES series(id) ON DELETE CASCADE,
  UNIQUE(seriesId, seasonNo)
);
CREATE TABLE IF NOT EXISTS episodes (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  seriesId  INTEGER NOT NULL,
  seasonId  INTEGER NOT NULL DEFAULT 1,
  episodeNo INTEGER NOT NULL,
  title     TEXT DEFAULT '',
  airDate   TEXT DEFAULT '',
  duration  REAL DEFAULT 0,
  movieId   INTEGER,
  sourceId  TEXT DEFAULT '',
  sourceUrl TEXT DEFAULT '',
  sourceName TEXT DEFAULT '',
  bangumiEpisodeId INTEGER,
  createdAt INTEGER DEFAULT 0,
  FOREIGN KEY(seriesId) REFERENCES series(id) ON DELETE CASCADE,
  UNIQUE(seriesId, seasonId, episodeNo)
);
-- round185 B3：与本地 episode 行解耦的 Bangumi 进度账本（换源/重建后按集号接回进度）
CREATE TABLE IF NOT EXISTS bangumi_progress (
  bangumiEpisodeId INTEGER PRIMARY KEY,
  seriesId   INTEGER,
  episodeNo  INTEGER,
  position   REAL DEFAULT 0,
  duration   REAL DEFAULT 0,
  watched    INTEGER DEFAULT 0,
  updatedAt  INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS follows (
  seriesId  INTEGER PRIMARY KEY,
  status    TEXT DEFAULT 'watching',
  favorite  INTEGER DEFAULT 0,
  addedAt   INTEGER DEFAULT 0,
  updatedAt INTEGER DEFAULT 0,
  FOREIGN KEY(seriesId) REFERENCES series(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS episode_progress (
  episodeId INTEGER PRIMARY KEY,
  position  REAL DEFAULT 0,
  duration  REAL DEFAULT 0,
  watched   INTEGER DEFAULT 0,
  skipOp    REAL DEFAULT 0,
  skipEd    REAL DEFAULT 0,
  updatedAt INTEGER DEFAULT 0,
  FOREIGN KEY(episodeId) REFERENCES episodes(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_series_provider ON series(provider, providerId);
CREATE INDEX IF NOT EXISTS idx_series_type ON series(type, airDate DESC);
CREATE INDEX IF NOT EXISTS idx_seasons_series ON seasons(seriesId);
CREATE INDEX IF NOT EXISTS idx_episodes_series ON episodes(seriesId, seasonId, episodeNo);
CREATE INDEX IF NOT EXISTS idx_episodes_movie ON episodes(movieId) WHERE movieId IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_follows_status ON follows(status, updatedAt DESC);
CREATE INDEX IF NOT EXISTS idx_episode_progress_watched ON episode_progress(watched, updatedAt DESC);

-- ============================================================
-- v6.9.5 在线阅读（在线书 / 网文）：服务端进度 + 章节持久缓存
-- 身份是 (adapter, bookUrl)，不走 movies 外键 —— 在线书没有本地记录。
-- ============================================================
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

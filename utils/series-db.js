// ================================================================
// utils/series-db.js —— round173 追番数据层
//   一部番 = series；季 = seasons；集 = episodes；
//   追番清单 = follows；分集进度 = episode_progress。
//
//   设计铁律：
//   1. 底层句柄从 require('./db').db 取（utils/db 导出的是模块对象，
//      ★ 不是 db 本身——写成 require('./db').upsertMovie 之类才对，
//      原生 sqlite 句柄在 .db 上）。
//   2. 不碰 movies 表任何列（FTS5 触发器历史事故，见 db.js round73 注释）。
//      本地文件关联只写 episodes.movieId。
//   3. 所有写操作幂等（upsert），便于刮削重跑、Bangumi 同步重放。
// ================================================================

const { db } = require('./db');

const now = () => Date.now();

// ---------- 预编译语句：series ----------
const upsertSeriesStmt = db.prepare(`
  INSERT INTO series (title, originalTitle, provider, providerId, type, overview,
                      posterPath, airDate, status, episodeCount, createdAt, updatedAt)
  VALUES (@title, @originalTitle, @provider, @providerId, @type, @overview,
          @posterPath, @airDate, @status, @episodeCount, @createdAt, @updatedAt)
  ON CONFLICT(provider, providerId) DO UPDATE SET
    title        = CASE WHEN @title <> '' THEN @title ELSE series.title END,
    originalTitle= CASE WHEN @originalTitle <> '' THEN @originalTitle ELSE series.originalTitle END,
    overview     = CASE WHEN @overview <> '' THEN @overview ELSE series.overview END,
    posterPath   = CASE WHEN @posterPath <> '' THEN @posterPath ELSE series.posterPath END,
    airDate      = CASE WHEN @airDate <> '' THEN @airDate ELSE series.airDate END,
    status       = @status,
    episodeCount = CASE WHEN @episodeCount > 0 THEN @episodeCount ELSE series.episodeCount END,
    type         = @type,
    updatedAt    = @updatedAt
`);

const getSeriesByIdStmt = db.prepare(`SELECT * FROM series WHERE id = ?`);
const getSeriesByProviderStmt = db.prepare(`SELECT * FROM series WHERE provider = ? AND providerId = ?`);

/**
 * 新增或更新一部番。
 * ★ provider+providerId 是幂等键；若调用方没给 providerId，
 *   退化成 ('custom', title+'|'+type)，保证同名番不会被重复插。
 */
function upsertSeries(s) {
  const provider = String(s.provider || 'custom').trim() || 'custom';
  const providerId = String(s.providerId || '').trim() ||
    `${String(s.title || '').trim()}|${String(s.type || 'cartoon').trim()}`;
  const t = now();
  const info = upsertSeriesStmt.run({
    title: String(s.title || '').trim(),
    originalTitle: String(s.originalTitle || ''),
    provider,
    providerId,
    type: String(s.type || 'cartoon'),
    overview: String(s.overview || ''),
    posterPath: String(s.posterPath || ''),
    airDate: String(s.airDate || ''),
    status: String(s.status || 'ongoing'),
    episodeCount: Number(s.episodeCount || 0),
    createdAt: t,
    updatedAt: t
  });
  // ON CONFLICT 时 lastInsertRowid 是已存在行的 rowid，也可直接用 provider 查回
  return getSeriesByProviderStmt.get(provider, providerId);
}

function getSeriesById(id) {
  return getSeriesByIdStmt.get(id) || null;
}

function getSeriesByProvider(provider, providerId) {
  return getSeriesByProviderStmt.get(provider, providerId) || null;
}

function searchSeries(keyword, limit = 30) {
  const kw = `%${String(keyword || '').trim()}%`;
  return db.prepare(`
    SELECT s.*, f.status AS followStatus
    FROM series s LEFT JOIN follows f ON f.seriesId = s.id
    WHERE s.title LIKE ? OR s.originalTitle LIKE ?
    ORDER BY (f.status = 'watching') DESC, s.airDate DESC
    LIMIT ?
  `).all(kw, kw, Number(limit) || 30);
}

/**
 * v6.9.2：按标题找一个已存在的番（搜索落库前查重）。
 * 放送表导入的番 provider 是 cycanime/anilist；Bangumi 搜索如果再插一条，
 * 同一部番会出现两张卡、追番状态也对不上。这里优先 title/originalTitle 精确命中。
 */
function findSeriesByTitle(title, originalTitle = '') {
  const t = String(title || '').trim();
  const o = String(originalTitle || '').trim();
  if (!t && !o) return null;
  return db.prepare(`
    SELECT * FROM series
    WHERE title = ? OR (originalTitle <> '' AND originalTitle = ?)
    ORDER BY (provider = 'bangumi') DESC, id ASC
    LIMIT 1
  `).get(t, o) || null;
}

function listSeries({ type = '', limit = 60, offset = 0 } = {}) {
  return db.prepare(`
    SELECT s.*, f.status AS followStatus, f.favorite
    FROM series s LEFT JOIN follows f ON f.seriesId = s.id
    WHERE (? = '' OR s.type = ?)
    ORDER BY s.airDate DESC, s.id DESC
    LIMIT ? OFFSET ?
  `).all(type, type, Number(limit) || 60, Number(offset) || 0);
}

// ---------- 预编译语句：seasons / episodes ----------
const upsertSeasonStmt = db.prepare(`
  INSERT INTO seasons (seriesId, seasonNo, title, posterPath)
  VALUES (@seriesId, @seasonNo, @title, @posterPath)
  ON CONFLICT(seriesId, seasonNo) DO UPDATE SET
    title = CASE WHEN @title <> '' THEN @title ELSE seasons.title END,
    posterPath = CASE WHEN @posterPath <> '' THEN @posterPath ELSE seasons.posterPath END
`);

function ensureSeason(seriesId, seasonNo = 1, title = '', posterPath = '') {
  upsertSeasonStmt.run({
    seriesId: Number(seriesId),
    seasonNo: Number(seasonNo) || 1,
    title: String(title || ''),
    posterPath: String(posterPath || '')
  });
  return db.prepare(`SELECT * FROM seasons WHERE seriesId = ? AND seasonNo = ?`)
    .get(Number(seriesId), Number(seasonNo) || 1);
}

const upsertEpisodeStmt = db.prepare(`
  INSERT INTO episodes (seriesId, seasonId, episodeNo, title, airDate, duration, movieId, createdAt)
  VALUES (@seriesId, @seasonId, @episodeNo, @title, @airDate, @duration, @movieId, @createdAt)
  ON CONFLICT(seriesId, seasonId, episodeNo) DO UPDATE SET
    title    = CASE WHEN @title <> '' THEN @title ELSE episodes.title END,
    airDate  = CASE WHEN @airDate <> '' THEN @airDate ELSE episodes.airDate END,
    duration = CASE WHEN @duration > 0 THEN @duration ELSE episodes.duration END,
    movieId  = CASE WHEN @movieId IS NOT NULL THEN @movieId ELSE episodes.movieId END
`);

/** 批量写入某季的分集（事务，供 Bangumi/AniList 刮削回填） */
function bulkUpsertEpisodes(seriesId, seasonNo, episodes) {
  const season = ensureSeason(seriesId, seasonNo);
  const t = now();
  const run = db.transaction((rows) => {
    for (const e of rows) {
      if (e.episodeNo == null) continue;
      upsertEpisodeStmt.run({
        seriesId: Number(seriesId),
        seasonId: season.id,
        episodeNo: Number(e.episodeNo),
        title: String(e.title || ''),
        airDate: String(e.airDate || ''),
        duration: Number(e.duration || 0),
        movieId: e.movieId != null ? Number(e.movieId) : null,
        createdAt: t
      });
    }
  });
  run(Array.isArray(episodes) ? episodes : []);
  return getEpisodes(seriesId, seasonNo);
}

/** 取某季全部分集（左连接进度，一次拿全） */
function getEpisodes(seriesId, seasonNo = 1) {
  const season = db.prepare(`SELECT id FROM seasons WHERE seriesId = ? AND seasonNo = ?`)
    .get(Number(seriesId), Number(seasonNo) || 1);
  if (!season) return [];
  return db.prepare(`
    SELECT e.*, p.position, p.duration AS progressDuration, p.watched, p.updatedAt AS progressAt
    FROM episodes e LEFT JOIN episode_progress p ON p.episodeId = e.id
    WHERE e.seasonId = ?
    ORDER BY e.episodeNo ASC
  `).all(season.id);
}

function getSeasons(seriesId) {
  return db.prepare(`SELECT * FROM seasons WHERE seriesId = ? ORDER BY seasonNo ASC`)
    .all(Number(seriesId));
}

/** round181：把在线源剧集挂到某季的分集上（按集号对齐）。
 *  episodes 入参：[{episodeNo, title, url}]，url 为该集详情页（resolve 用）。
 *  已有本地 movieId 的集不动（本地优先，别覆盖用户已下载的文件）。 */
function applyOnlineSource(seriesId, seasonNo, sourceId, sourceName, eps) {
  const no = Number(seasonNo) || 1;
  let season = db.prepare(`SELECT id FROM seasons WHERE seriesId = ? AND seasonNo = ?`)
    .get(Number(seriesId), no);
  if (!season) {
    /* round185：在线源可能是用户第一次接触这部番 —— backfill 还没跑过（或 AniList 不可达），
     * 此时季是空的，直接更新会得到「季度不存在」。这里自建季，否则「搜到源却挂不上」
     * 就断在最后一步，且提示语完全看不出真因。 */
    try {
      db.prepare(`INSERT INTO seasons (seriesId, seasonNo, title) VALUES (?, ?, ?)`)
        .run(Number(seriesId), no, '');
    } catch (e) { /* 并发插入撞 UNIQUE：下面重查即可 */ }
    season = db.prepare(`SELECT id FROM seasons WHERE seriesId = ? AND seasonNo = ?`)
      .get(Number(seriesId), no);
  }
  if (!season) return { updated: 0, error: '季度创建失败' };
  const update = db.prepare(`UPDATE episodes SET sourceId = ?, sourceUrl = ?, sourceName = ?
    WHERE seasonId = ? AND episodeNo = ? AND movieId IS NULL`);
  let updated = 0;
  const tx = db.transaction(() => {
    for (const ep of (Array.isArray(eps) ? eps : [])) {
      const no = Number(ep.episodeNo);
      if (!no || !ep.url) continue;
      const r = update.run(String(sourceId || ''), String(ep.url || ''), String(sourceName || ''), season.id, no);
      updated += r.changes;
      // 在线源带来的集号若本地还没有，补一行（没有 seasonId/集号时也能看）
      if (r.changes === 0) {
        const exists = db.prepare(`SELECT id FROM episodes WHERE seasonId = ? AND episodeNo = ?`).get(season.id, no);
        if (!exists) {
          db.prepare(`INSERT INTO episodes (seriesId, seasonId, episodeNo, title, sourceId, sourceUrl, sourceName, createdAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(Number(seriesId), season.id, no, String(ep.title || ('第' + no + '集')),
            String(sourceId || ''), String(ep.url || ''), String(sourceName || ''), Date.now());
          updated++;
        }
      }
    }
  });
  try { tx(); } catch (e) { return { updated, error: e.message }; }
  return { updated, error: '' };
}

/** round181：取某集的在线源信息（给 /resolve 用） */
function getEpisodeSource(episodeId) {
  return db.prepare(`SELECT id, seriesId, episodeNo, sourceId, sourceUrl, sourceName, movieId
    FROM episodes WHERE id = ?`).get(Number(episodeId)) || null;
}

/** 把本地 movie 挂到某一集上（下载入库后调用） */
function linkEpisodeMovie(episodeId, movieId) {
  const r = db.prepare(`UPDATE episodes SET movieId = ? WHERE id = ?`)
    .run(movieId != null ? Number(movieId) : null, Number(episodeId));
  return r.changes > 0;
}

// ---------- follows ----------
const setFollowStmt = db.prepare(`
  INSERT INTO follows (seriesId, status, favorite, addedAt, updatedAt)
  VALUES (@seriesId, @status, @favorite, @addedAt, @updatedAt)
  ON CONFLICT(seriesId) DO UPDATE SET
    status = @status,
    favorite = CASE WHEN @favorite >= 0 THEN @favorite ELSE follows.favorite END,
    updatedAt = @updatedAt
`);

// round185 B1：对齐 Kazumi 六态。onhold=搁置（想弃但没死心）、dropped=抛弃（彻底放弃）
const FOLLOW_STATUS = ['watching', 'planned', 'onhold', 'completed', 'dropped'];

function setFollow(seriesId, status = 'watching', favorite = -1) {
  if (!FOLLOW_STATUS.includes(status)) throw new Error('无效追番状态: ' + status);
  const t = now();
  setFollowStmt.run({ seriesId: Number(seriesId), status, favorite: Number(favorite), addedAt: t, updatedAt: t });
  return getSeriesById(seriesId);
}

function unfollow(seriesId) {
  return db.prepare(`DELETE FROM follows WHERE seriesId = ?`).run(Number(seriesId)).changes > 0;
}

function getFollowStatus(seriesId) {
  const r = db.prepare(`SELECT status FROM follows WHERE seriesId = ?`).get(Number(seriesId));
  return r ? r.status : null;
}

/**
 * 追番看板：每个已追番的番，带总集数/已看集数/下一集。
 * ★ nextEpisode = 最小未看集号，前端「继续看」直接用它。
 */
function getFollowBoard(status = '', type = '') {
  const st = String(status || '');
  /* v6.9.9：按 type 过滤，让追番（cartoon）与追剧（drama）共用同一张表但互不串页。
     type 为空时保持旧行为（返回全部），不影响既有调用。 */
  const tp = String(type || '');
  return db.prepare(`
    SELECT s.*, f.status AS followStatus, f.favorite, f.updatedAt AS followUpdatedAt,
      (SELECT COUNT(*) FROM episodes e WHERE e.seriesId = s.id) AS episodeTotal,
      (SELECT COUNT(*) FROM episodes e JOIN episode_progress p ON p.episodeId = e.id
         WHERE e.seriesId = s.id AND p.watched = 1) AS watchedCount,
      (SELECT MIN(e.episodeNo) FROM episodes e LEFT JOIN episode_progress p ON p.episodeId = e.id
         WHERE e.seriesId = s.id AND (p.watched IS NULL OR p.watched = 0)) AS nextEpisode,
      /* nextEpisodeId：前端「继续看第 N 集」要真续播（resumeFromHistory 需要 episodeId），
         原来只有集号 → 按钮只能开详情页，文案与行为不符。 */
      (SELECT e.id FROM episodes e LEFT JOIN episode_progress p ON p.episodeId = e.id
         WHERE e.seriesId = s.id AND (p.watched IS NULL OR p.watched = 0)
         ORDER BY e.episodeNo ASC LIMIT 1) AS nextEpisodeId
    FROM follows f JOIN series s ON s.id = f.seriesId
    WHERE (? = '' OR f.status = ?)
      AND (? = '' OR s.type = ?)
    ORDER BY f.updatedAt DESC
  `).all(st, st, tp, tp);
}

// ---------- episode_progress ----------
const setEpisodeProgressStmt = db.prepare(`
  INSERT INTO episode_progress (episodeId, position, duration, watched, updatedAt)
  VALUES (@episodeId, @position, @duration,
          CASE WHEN @watched >= 0 THEN @watched ELSE 0 END, @updatedAt)
  ON CONFLICT(episodeId) DO UPDATE SET
    position = @position,
    duration = CASE WHEN @duration > 0 THEN @duration ELSE episode_progress.duration END,
    watched  = CASE WHEN @watched >= 0 THEN @watched ELSE episode_progress.watched END,
    updatedAt = @updatedAt
`);

/**
 * 上报某集进度。
 * watched 传 -1 表示「不改」（只更新位置）；0/1 表示明确设置。
 * ★ 与影片级一致：position/duration >= 0.95 视为看完，自动置 watched=1。
 */
function setEpisodeProgress(episodeId, { position = 0, duration = 0, watched = -1 } = {}) {
  const eid = Number(episodeId);
  let w = Number(watched);
  if (w < 0 && duration > 0 && position / duration >= 0.95) w = 1;
  setEpisodeProgressStmt.run({
    episodeId: eid,
    position: Number(position) || 0,
    duration: Number(duration) || 0,
    watched: w,
    updatedAt: now()
  });
  /* round185 B3：双键 —— 若这集绑了 Bangumi episode id，同步写进解耦账本。
   * 写失败不影响本地进度（账本是附加能力，不是主链路）。 */
  try {
    const ep = db.prepare(`SELECT seriesId, episodeNo, bangumiEpisodeId FROM episodes WHERE id = ?`).get(eid);
    if (ep && ep.bangumiEpisodeId) {
      db.prepare(`INSERT INTO bangumi_progress
          (bangumiEpisodeId, seriesId, episodeNo, position, duration, watched, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(bangumiEpisodeId) DO UPDATE SET
            position = excluded.position,
            duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE bangumi_progress.duration END,
            watched  = CASE WHEN excluded.watched  >= 0 THEN excluded.watched  ELSE bangumi_progress.watched  END,
            updatedAt = excluded.updatedAt`)
        .run(Number(ep.bangumiEpisodeId), Number(ep.seriesId), Number(ep.episodeNo),
             Number(position) || 0, Number(duration) || 0,
             w >= 0 ? w : 0, now());
    }
  } catch (e) { /* 账本写失败不阻塞 */ }
  return getEpisodeProgress(eid);
}

/**
 * round185 B3：按 Bangumi 集号把账本里的进度接回当前本地 episode 行。
 * 用于番剧重建 / 换源后 episode 行被替换的场景 —— 这是「进度不丢」的真解。
 * @returns {{restored:number, skipped:number}}
 */
function restoreBangumiProgress(seriesId, seasonNo = 1) {
  const eps = db.prepare(`SELECT e.id, e.episodeNo, e.bangumiEpisodeId
    FROM episodes e JOIN seasons s ON s.id = e.seasonId
    WHERE e.seriesId = ? AND s.seasonNo = ?`).all(Number(seriesId), Number(seasonNo) || 1);
  // 没有 bangumiEpisodeId 的集，用 (seriesId, episodeNo) 在账本里反查
  const byNo = db.prepare(`SELECT * FROM bangumi_progress WHERE seriesId = ? AND episodeNo = ? ORDER BY updatedAt DESC LIMIT 1`);
  let restored = 0, skipped = 0;
  const tx = db.transaction(() => {
    for (const e of eps) {
      const rec = e.bangumiEpisodeId
        ? db.prepare(`SELECT * FROM bangumi_progress WHERE bangumiEpisodeId = ?`).get(Number(e.bangumiEpisodeId))
        : byNo.get(Number(seriesId), Number(e.episodeNo));
      if (!rec) { skipped++; continue; }
      // 只在本地没有更"新"的进度时回填，避免覆盖用户刚看的
      const cur = getEpisodeProgress(e.id);
      if (cur && Number(cur.updatedAt) >= Number(rec.updatedAt)) { skipped++; continue; }
      setEpisodeProgressStmt.run({
        episodeId: Number(e.id),
        position: Number(rec.position) || 0,
        duration: Number(rec.duration) || 0,
        watched: Number(rec.watched) || 0,
        updatedAt: Number(rec.updatedAt) || now()
      });
      restored++;
    }
  });
  try { tx(); } catch (err) { return { restored, skipped, error: err.message }; }
  return { restored, skipped };
}

function getEpisodeProgress(episodeId) {
  return db.prepare(`SELECT * FROM episode_progress WHERE episodeId = ?`).get(Number(episodeId)) || null;
}

/** 第一档②：设置某集的跳过片头/片尾区间（秒）。先确保有进度行，再 UPDATE。 */
function setEpisodeSkip(episodeId, { skipOp = 0, skipEd = 0 } = {}) {
  const eid = Number(episodeId);
  if (!eid) return null;
  // 借 setEpisodeProgress 确保行存在（watched=-1 不改其它字段）
  setEpisodeProgressStmt.run({ episodeId: eid, position: 0, duration: 0, watched: -1, updatedAt: now() });
  db.prepare(`UPDATE episode_progress SET skipOp = ?, skipEd = ?, updatedAt = ? WHERE episodeId = ?`)
    .run(Number(skipOp) || 0, Number(skipEd) || 0, now(), eid);
  return getEpisodeProgress(eid);
}

/* ---------- D5.1 集数级自评打分 + 短评 ----------
   rating：1~10 整数，0 = 未评（清除）；shortComment：≤200 字。
   行不存在时先建空进度行（watched=-1 不改其它字段），与 setEpisodeSkip 同范式。
   rating 传 null/undefined 表示「不改」，传 0 表示「清除评分」。 */
const MAX_COMMENT_LEN = 200;

function normalizeRating(v) {
  if (v === null || v === undefined || v === '') return null;      // 不改
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.min(10, Math.max(0, n));
}

function normalizeComment(v) {
  if (v === null || v === undefined) return null;                   // 不改
  return String(v).replace(/\s+/g, ' ').trim().slice(0, MAX_COMMENT_LEN);
}

function setEpisodeRating(episodeId, { rating, shortComment } = {}) {
  const eid = Number(episodeId);
  if (!eid) return null;
  const r = normalizeRating(rating);
  const c = normalizeComment(shortComment);
  if (r === null && c === null) return getEpisodeProgress(eid);     // 什么都没传
  setEpisodeProgressStmt.run({ episodeId: eid, position: 0, duration: 0, watched: -1, updatedAt: now() });
  if (r !== null) {
    db.prepare('UPDATE episode_progress SET rating = ?, ratedAt = ?, updatedAt = ? WHERE episodeId = ?')
      .run(r, r > 0 ? now() : 0, now(), eid);
  }
  if (c !== null) {
    db.prepare('UPDATE episode_progress SET shortComment = ?, updatedAt = ? WHERE episodeId = ?')
      .run(c, now(), eid);
  }
  return getEpisodeProgress(eid);
}

/** 某部番所有已评分的集（详情页「我的评价」列表） */
function getSeriesRatings(seriesId) {
  return db.prepare(`
    SELECT e.id AS episodeId, e.episodeNo, e.title AS episodeTitle,
           p.rating, p.shortComment, p.ratedAt
    FROM episode_progress p JOIN episodes e ON e.id = p.episodeId
    WHERE e.seriesId = ? AND (p.rating > 0 OR p.shortComment != '')
    ORDER BY e.episodeNo ASC
  `).all(Number(seriesId));
}

/* ---------- D5.1 整部番的自评打分 + 短评（存 series.myRating/myComment） ----------
   与集数级同一套归一化规则：rating 1~10（0=清除），shortComment ≤200 字；
   传 null/undefined 表示「不改」。 */
function getSeriesMyRating(seriesId) {
  const id = Number(seriesId);
  const empty = { rating: 0, shortComment: '', ratedAt: 0 };
  if (!id) return empty;
  const r = db.prepare('SELECT myRating, myComment, myRatedAt FROM series WHERE id = ?').get(id);
  if (!r) return empty;
  return {
    rating: Number(r.myRating) || 0,
    shortComment: r.myComment || '',
    ratedAt: Number(r.myRatedAt) || 0
  };
}

function setSeriesMyRating(seriesId, { rating, shortComment } = {}) {
  const id = Number(seriesId);
  if (!id) return null;
  const exists = db.prepare('SELECT id FROM series WHERE id = ?').get(id);
  if (!exists) return null;
  const r = normalizeRating(rating);
  const c = normalizeComment(shortComment);
  if (r === null && c === null) return getSeriesMyRating(id);
  const t = now();
  if (r !== null) {
    db.prepare('UPDATE series SET myRating = ?, myRatedAt = ?, updatedAt = ? WHERE id = ?')
      .run(r, r > 0 ? t : 0, t, id);
  }
  if (c !== null) {
    db.prepare('UPDATE series SET myComment = ?, updatedAt = ? WHERE id = ?')
      .run(c, t, id);
  }
  return getSeriesMyRating(id);
}

function getEpisodeProgressMap(seriesId) {
  const rows = db.prepare(`
    SELECT p.episodeId, p.position, p.duration, p.watched, p.updatedAt
    FROM episode_progress p JOIN episodes e ON e.id = p.episodeId
    WHERE e.seriesId = ?
  `).all(Number(seriesId));
  const map = {};
  for (const r of rows) map[r.episodeId] = r;
  return map;
}

function clearEpisodeProgress(episodeId) {
  return db.prepare(`DELETE FROM episode_progress WHERE episodeId = ?`).run(Number(episodeId)).changes > 0;
}

/**
 * v6.9.2：追番首页「历史观看」。
 * 每部番只留最近看的一集（继续观看语义，避免同一部剧刷屏）。
 * 在线集走 episode_progress；本地集（episodes.movieId）走 playback_progress，
 * 两条链路的 position/duration/updatedAt 在这里合并，取较新的一条。
 */
function getRecentEpisodes(limit = 20, type = '') {
  const want = Math.min(50, Math.max(1, Number(limit) || 20));
  const tp = String(type || '');
  // 多取几倍再按 seriesId 去重：一部番可能刚连看三集
  const rows = db.prepare(`
    SELECT s.id AS seriesId, s.title, s.posterPath, s.type,
           e.id AS episodeId, e.episodeNo, e.movieId,
           e.sourceId, e.sourceName, e.sourceUrl,
           COALESCE(ep.position, 0)   AS epPosition,
           COALESCE(ep.duration, 0)   AS epDuration,
           COALESCE(ep.watched, 0)    AS epWatched,
           COALESCE(ep.updatedAt, 0)  AS epUpdatedAt,
           COALESCE(pp.position, 0)   AS ppPosition,
           COALESCE(pp.duration, 0)   AS ppDuration,
           COALESCE(pp.updatedAt, 0)  AS ppUpdatedAt
    FROM episodes e
    JOIN series s ON s.id = e.seriesId
    LEFT JOIN episode_progress ep ON ep.episodeId = e.id
    LEFT JOIN playback_progress pp ON pp.movieId = e.movieId
    WHERE ((ep.episodeId IS NOT NULL AND (ep.position > 10 OR ep.watched = 1))
       OR (pp.movieId IS NOT NULL AND pp.position > 10))
      AND (? = '' OR s.type = ?)
    ORDER BY MAX(COALESCE(ep.updatedAt, 0), COALESCE(pp.updatedAt, 0)) DESC
    LIMIT ?
  `).all(tp, tp, want * 3);

  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (seen.has(r.seriesId)) continue;
    seen.add(r.seriesId);
    const useEp = (r.epUpdatedAt || 0) >= (r.ppUpdatedAt || 0);
    const position = Number(useEp ? r.epPosition : r.ppPosition) || 0;
    const duration = Number(useEp ? r.epDuration : r.ppDuration) || 0;
    out.push({
      seriesId: r.seriesId,
      title: r.title,
      posterPath: r.posterPath,
      episodeId: r.episodeId,
      episodeNo: r.episodeNo,
      movieId: Number(r.movieId) || 0,
      sourceId: r.sourceId || '',
      sourceName: r.sourceName || '',
      sourceUrl: r.sourceUrl || '',
      position,
      duration,
      watched: useEp ? (r.epWatched ? 1 : 0) : 0,
      percent: duration > 0 ? Math.min(100, Math.round(position / duration * 100)) : 0,
      updatedAt: Math.max(Number(r.epUpdatedAt) || 0, Number(r.ppUpdatedAt) || 0)
    });
    if (out.length >= want) break;
  }
  return out;
}

/**
 * 从新番放送表数据批量 upsert 成 series，并标注每部是否已入库/已追番。
 * ★ 幂等键 = (provider, providerId)，providerId 优先 anilistId > bangumiId > cycId > 标题。
 * 同一部番在不同源重复出现时按标题去重（归一化去空格/符号）。
 * 返回 { items:[{title, cover, provider, providerId, seriesId, followStatus, episode, airingAt}], count }
 */
function importFromCalendar(days) {
  const seen = new Set();
  const items = [];
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '').trim();
  for (const day of (Array.isArray(days) ? days : [])) {
    for (const it of (Array.isArray(day.items) ? day.items : [])) {
      const title = String(it.title || '').trim();
      if (!title || title === '(未命名)') continue;
      const key = norm(title);
      if (seen.has(key)) continue;
      seen.add(key);

      let provider = 'custom', providerId = '';
      if (it.anilistId != null) { provider = 'anilist'; providerId = String(it.anilistId); }
      else if (it.bangumiId != null) { provider = 'bangumi'; providerId = String(it.bangumiId); }
      else if (it.cycId != null) { provider = 'cycanime'; providerId = String(it.cycId); }
      else providerId = key;

      const s = upsertSeries({
        title,
        provider,
        providerId,
        type: 'cartoon',
        posterPath: String(it.cover || ''),
        status: 'ongoing',
        episodeCount: Number(it.totalEps || 0)
      });
      items.push({
        title,
        cover: String(it.cover || ''),
        provider,
        providerId,
        seriesId: s.id,
        followStatus: getFollowStatus(s.id),
        episode: it.episode != null ? it.episode : null,
        airingAt: it.airingAt || null,
        date: day.date || '',
        /* 放送表源（cycanime）自带评分与总集数时直接透传：
         * 海报评分先显示它，Bangumi 评分回来后再覆盖（少一次等待） */
        score: it.score != null && Number(it.score) > 0 ? Number(it.score) : null,
        totalEps: it.totalEps != null ? Number(it.totalEps) : null
      });
    }
  }
  return { items, count: items.length };
}

// ---------- 组合查询：番详情（含季/集/追番状态/进度） ----------
function getSeriesDetail(seriesId) {
  const series = getSeriesById(seriesId);
  if (!series) return null;
  return {
    series,
    seasons: getSeasons(seriesId),
    episodes: getEpisodes(seriesId, 1),
    followStatus: getFollowStatus(seriesId)
  };
}

module.exports = {
  FOLLOW_STATUS,
  upsertSeries,
  getSeriesById,
  getSeriesByProvider,
  searchSeries,
  findSeriesByTitle,
  listSeries,
  ensureSeason,
  getSeasons,
  bulkUpsertEpisodes,
  getEpisodes,
  applyOnlineSource,
  getEpisodeSource,
  linkEpisodeMovie,
  setFollow,
  unfollow,
  getFollowStatus,
  getFollowBoard,
  setEpisodeProgress,
  setEpisodeSkip,
  setEpisodeRating,
  getSeriesRatings,
  getSeriesMyRating,
  setSeriesMyRating,
  restoreBangumiProgress,
  getEpisodeProgress,
  getEpisodeProgressMap,
  clearEpisodeProgress,
  getRecentEpisodes,
  getSeriesDetail,
  importFromCalendar
};

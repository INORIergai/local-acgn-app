const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { cacheSub } = require('./cache-paths');

/* round112：允许用环境变量把库指到别处。
 * 唯一用途是「离线压测 / 回归脚本用真实库的副本跑，不污染线上库」——
 * 生产（EXE / 开发树直跑）不设这个变量，路径与旧版完全一致。 */
const dbPath = process.env.CINEMAVAULT_DB_PATH
    ? path.resolve(process.env.CINEMAVAULT_DB_PATH)
    : path.join(__dirname, '../db/movie.db');
const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('wal_autocheckpoint = 1000');
db.pragma('CHECKPOINT');

// 增加连接状态标记，解决重复关闭报错
let _dbIsOpen = true;

// 进程正常退出执行checkpoint，把wal合并入主库，防止数据残留在wal文件
function safeDbClose() {
  if (!_dbIsOpen) return;
  try {
    db.pragma('CHECKPOINT');
    db.close();
    _dbIsOpen = false;
    console.log('[db关闭] 数据库已正常关闭');
  } catch (e) {
    _dbIsOpen = false;
    console.log('[db关闭]', e.message);
  }
}
process.on('SIGINT', safeDbClose);
process.on('SIGTERM', safeDbClose);

// ========== 空库引导：无 movies 表时执行完整建库脚本 ==========
function bootstrapSchema() {
  const hasMovies = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='movies'"
  ).get();
  if (hasMovies) return;
  const schemaPath = path.join(__dirname, '../db/schema.sql');
  if (fs.existsSync(schemaPath)) {
    console.log('[数据库] 检测到空库，正在执行 db/schema.sql 建库...');
    db.exec(fs.readFileSync(schemaPath, 'utf8'));
    console.log('[数据库] 建库完成');
  } else {
    console.error('[数据库] 警告：movies 表不存在且 db/schema.sql 缺失，无法建库');
  }
}
bootstrapSchema();

// ========== FTS5 全文索引（标题/番号/文件名/简介），供 Ctrl+K 快速搜索 ==========
function ensureFts() {
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS movies_fts USING fts5(
        title, cleanName, avid, fileName, overview,
        content='movies', content_rowid='id',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS movies_fts_insert AFTER INSERT ON movies BEGIN
        INSERT INTO movies_fts(rowid, title, cleanName, avid, fileName, overview)
        VALUES (new.id, new.title, new.cleanName, new.avid, new.fileName, new.overview);
      END;

      CREATE TRIGGER IF NOT EXISTS movies_fts_delete AFTER DELETE ON movies BEGIN
        INSERT INTO movies_fts(movies_fts, rowid, title, cleanName, avid, fileName, overview)
        VALUES ('delete', old.id, old.title, old.cleanName, old.avid, old.fileName, old.overview);
      END;
    `);

    // ⚠️ movies_fts_update 必须**先 DROP 再建**，不能用 IF NOT EXISTS。
    // 历史版本的这个触发器是无条件触发（AFTER UPDATE 无 WHEN），而 movies_fts 是
    // content='movies' 的外部内容表：更新任何一列（哪怕只改 producer）都会让
    // 「FTS5 delete + insert」这套手写语句的 delete 失效，紧接着的 insert 撞上
    // 已存在的 rowid → SQLITE_CONSTRAINT_PRIMARYKEY。
    // 结果就是**整张 movies 表任何 UPDATE 都失败**（收藏/评分/播放次数/重新刮削全挂）。
    // 正确做法：只在「被索引的那几列真的变了」时才重建该行，其余更新完全不碰索引。
    db.exec(`DROP TRIGGER IF EXISTS movies_fts_update`);
    db.exec(`
      CREATE TRIGGER movies_fts_update AFTER UPDATE ON movies
      WHEN old.title IS NOT new.title
        OR old.cleanName IS NOT new.cleanName
        OR old.avid IS NOT new.avid
        OR old.fileName IS NOT new.fileName
        OR old.overview IS NOT new.overview
      BEGIN
        INSERT INTO movies_fts(movies_fts, rowid, title, cleanName, avid, fileName, overview)
        VALUES ('delete', old.id, old.title, old.cleanName, old.avid, old.fileName, old.overview);
        INSERT INTO movies_fts(rowid, title, cleanName, avid, fileName, overview)
        VALUES (new.id, new.title, new.cleanName, new.avid, new.fileName, new.overview);
      END;
    `);
    // 已有数据回填：rebuild 会从 content 表（movies）重建整个索引。
    // 注意不能用 COUNT(*) FROM movies_fts 判断（外部内容表它读的是 movies 本身，
    // 索引为空时也非零），要看索引影子表 movies_fts_data。
    const movieCount = db.prepare('SELECT COUNT(*) as c FROM movies').get().c;
    const idxCount = db.prepare('SELECT COUNT(*) as c FROM movies_fts_data').get().c;
    if (movieCount > 0 && idxCount === 0) {
      db.prepare(`INSERT INTO movies_fts(movies_fts) VALUES('rebuild')`).run();
      console.log('[FTS] 已回填全文索引');
    }
  } catch (e) {
    console.log('[FTS] 全文索引初始化失败（不影响其他功能）:', e.message);
  }
}

/* ★ 2026-09-25 round27：FTS 影子表损坏自愈
 *
 * 症状（实测踩到）：`PRAGMA integrity_check` 返回 ok、所有表都能 COUNT(*)，
 *   但**任何会触发 movies_fts_update 的 UPDATE 都报 `database disk image is malformed`**。
 *   于是「编辑标题 / 重命名 / 重新刮削写片名」全部失败，前端只显示「保存失败」，
 *   看起来像前端 bug，实际是 SQLite B-tree（FTS 影子表 movies_fts_data/_idx/_docsize）
 *   里指向的页坏了。
 * 判据：真正去 FTS 里写一次（delete+insert 同一行），在事务里做完再强制回滚 ——
 *   能写通就是好的，抛 malformed 就是坏的。比 integrity-check 命令准（后者对
 *   外部内容表不检查影子表的一致性）。
 * 修法：`INSERT INTO movies_fts(movies_fts) VALUES('rebuild')`，从 movies 重建整索引。
 */
function ftsIsWritable() {
  let row;
  try {
    row = db.prepare('SELECT id, title, cleanName, avid, fileName, overview FROM movies LIMIT 1').get();
  } catch (e) {
    return { ok: false, error: e.message };
  }
  if (!row) return { ok: true };   // 空库无从判断，当作可写

  const ROLLBACK = '__fts_probe_rollback__';
  try {
    db.transaction(() => {
      db.prepare(`INSERT INTO movies_fts(movies_fts, rowid, title, cleanName, avid, fileName, overview)
                  VALUES ('delete', ?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.title, row.cleanName, row.avid, row.fileName, row.overview);
      db.prepare(`INSERT INTO movies_fts(rowid, title, cleanName, avid, fileName, overview)
                  VALUES (?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.title, row.cleanName, row.avid, row.fileName, row.overview);
      throw new Error(ROLLBACK);   // 探测完立刻回滚，不留任何改动
    })();
    return { ok: true };
  } catch (e) {
    if (e.message === ROLLBACK) return { ok: true };
    return { ok: false, error: e.message };
  }
}

/** 重建全文索引。可被路由 / 扫描器在撞到 malformed 时调用。 */
function rebuildFts(reason) {
  try {
    const t0 = Date.now();
    db.prepare(`INSERT INTO movies_fts(movies_fts) VALUES('rebuild')`).run();
    console.log(`[FTS] 已重建全文索引${reason ? '（' + reason + '）' : ''}，用时 ${Date.now() - t0}ms`);
    // round34 批次B：数据库自愈 → 站内通知（函数内延迟 require，避免与 notify.js 循环依赖）
    if (reason) {
      try {
        require('./notify').notify('dbHeal', '🛠️ 数据库已自动修复',
          `检测到全文索引损坏并已自动重建（${reason}），数据未丢失。`, { level: 'warn' });
      } catch (e) { /* 通知失败不影响自愈 */ }
    }
    return { ok: true };
  } catch (e) {
    console.log('[FTS] 重建失败:', e.message);
    return { ok: false, error: e.message };
  }
}

/** 启动自检：索引坏了就重建，避免「所有标题类写入全失败」这种隐性全站故障。 */
function healFtsAtStartup() {
  const probe = ftsIsWritable();
  if (probe.ok) return probe;
  console.log('[FTS] ⚠️ 检测到全文索引损坏（写入探测失败）:', probe.error);
  return rebuildFts('启动自愈');
}

/** 「malformed」类错误 = 库/索引物理损坏，值得先自愈再重试一次 */
function isMalformedError(e) {
  const m = (e && e.message) || '';
  return /malformed|database disk image/i.test(m);
}

/**
 * 包一层：写入时若撞到 malformed，先重建 FTS 再重试一次。
 * 用于「标题 / 文件名 / 番号 / 简介」这类会触发 FTS 的写操作。
 */
function withFtsHeal(fn, label) {
  try {
    return fn();
  } catch (e) {
    if (!isMalformedError(e)) throw e;
    console.log(`[FTS] ${label || '写入'} 撞到损坏，自动重建后重试:`, e.message);
    rebuildFts(label || '写入自愈');
    return fn();   // 重建后再试一次；仍失败就把错误抛给上层
  }
}

ensureFts();
healFtsAtStartup();

/* ========== v6.9.44：海报路径归一化 ==========
   历史数据里 localPosterPath 有好几种写法：
     ① 'cache/posters/xxx.jpg'    —— 规范
     ② 'cache/posters\xxx.jpg'   —— Windows 反斜杠
     ③ 'C:\...\CinemaVault-Cache\posters\xxx.jpg' —— 绝对路径（换机即废）
     ④ 指向**扫描目录里的原图**（漫画/小说的 cacheLocalCover 以前这么写）
   统一成 ①：只留「缓存根 + 文件名」，缓存跟着安装目录走，应用搬家不会失效。
   缓存里确实没有这张图的，原值若还指向一个真实存在的文件就留着当**重建源**
   （utils/poster-recover.js 靠它离线恢复），否则也归一成 ① 并由体检标 missing。 */
function normalizePosterPaths() {
  try {
    const rows = db.prepare(
      "SELECT id, localPosterPath FROM movies " +
      "WHERE localPosterPath IS NOT NULL AND TRIM(localPosterPath) <> '' " +
      "AND localPosterPath NOT LIKE 'cache/posters/%'"
    ).all();
    if (!rows.length) return;
    const upd = db.prepare('UPDATE movies SET localPosterPath = ? WHERE id = ?');
    let fixed = 0, kept = 0;
    const tx = db.transaction((list) => {
      for (const r of list) {
        const raw = String(r.localPosterPath || '').trim();
        const base = path.basename(raw.replace(/\\/g, '/'));
        if (!base || base === '.' || base === '..') continue;
        let inCache = false;
        try { inCache = fs.existsSync(path.join(cacheSub('posters'), base)); } catch (e) { }
        if (inCache) { upd.run('cache/posters/' + base, r.id); fixed++; continue; }
        let srcOk = false;
        try { srcOk = path.isAbsolute(raw) && fs.existsSync(raw); } catch (e) { }
        if (srcOk) { upd.run(raw, r.id); kept++; }
        else { upd.run('cache/posters/' + base, r.id); fixed++; }
      }
    });
    tx(rows);
    console.log('[数据库迁移] 海报路径归一化：' + fixed + ' 条改为 cache/posters 相对路径，' +
      kept + ' 条保留为离线重建源');
  } catch (e) {
    console.log('[数据库迁移] 海报路径归一化失败:', e.message);
  }
}

// ========== 自动迁移：补全缺失字段 ==========
function migrate() {
  const movieColumns = db.prepare('PRAGMA table_info(movies)').all();
  const movieFields = movieColumns.map(c => c.name);

  const addMovieFields = [
    ['type', 'TEXT DEFAULT "jav"'],
    ['rating', 'REAL DEFAULT 0'],
    ['note', 'TEXT DEFAULT ""'],
    ['hotScore', 'REAL DEFAULT 0'],
    ['watched', 'INTEGER DEFAULT 0'],
    ['addedTime', 'INTEGER DEFAULT 0'],
    // round37：用户手动上传/更换过的封面 → 置 1，之后任何自动刮削/扫描/补封面都不得覆盖
    ['posterLocked', 'INTEGER DEFAULT 0'],
    // round71：海报体检结果。有了它才能「只换坏的」——此前判断封面健康的唯一标准是
    // posterPath 非空，于是 1100 张视频抽帧截图被当成健康，任何自动补封面都跳过它们。
    ['posterHealth', 'TEXT DEFAULT ""'],        // ok / suspect / bad / missing
    ['posterHealthReason', 'TEXT DEFAULT ""'],  // 判定理由，如「视频截图(16:9宽幅)」
    ['posterHealthAt', 'INTEGER DEFAULT 0'],     // 判定时间戳（毫秒）
    // ★ round132：用户手改过的字段清单（逗号分隔，如 "title,overview"）。
    // 起因：编辑弹窗保存只写 SQLite，而扫描时标题按「NFO → 网络 → 文件名清洗」推导，
    // 从不看库里已有值 ⇒ 手改标题在下一次扫描就被文件名冲掉（实测复现）。
    // 有了这列，扫描遇到用户手改过的字段一律让路，除非本次 NFO 里给了真标题。
    ['manualFields', 'TEXT DEFAULT ""']
  ];

  for (const [name, def] of addMovieFields) {
    if (!movieFields.includes(name)) {
      db.exec(`ALTER TABLE movies ADD COLUMN ${name} ${def}`);
      console.log(`[数据库迁移] movies 表新增字段: ${name}`);
    }
  }

  // 第一档②：跳过片头片尾区间按 series/episode 存 DB（替代按片名存 localStorage）
  try {
    const epCols = db.prepare('PRAGMA table_info(episode_progress)').all().map(c => c.name);
    for (const [name, def] of [['skipOp', 'REAL DEFAULT 0'], ['skipEd', 'REAL DEFAULT 0']]) {
      if (!epCols.includes(name)) {
        db.exec(`ALTER TABLE episode_progress ADD COLUMN ${name} ${def}`);
        console.log(`[数据库迁移] episode_progress 表新增字段: ${name}`);
      }
    }
  } catch (e) { /* 表还不存在时忽略（首次建库在建表之后才有） */ }

  // round181：追番在线源闭环——每集可挂一个在线源（sourceId/sourceUrl），与 movieId 二选一播放
  try {
    const epCols2 = db.prepare('PRAGMA table_info(episodes)').all().map(c => c.name);
    for (const [name, def] of [
      ['sourceId', 'TEXT DEFAULT ""'],
      ['sourceUrl', 'TEXT DEFAULT ""'],
      ['sourceName', 'TEXT DEFAULT ""']
    ]) {
      if (!epCols2.includes(name)) {
        db.exec(`ALTER TABLE episodes ADD COLUMN ${name} ${def}`);
        console.log(`[数据库迁移] episodes 表新增字段: ${name}`);
      }
    }
  } catch (e) { /* 表还不存在时忽略 */ }

  /* round185 B3：进度双键。
   * episodes 记住 Bangumi 的 episode id —— 番剧被删了重导、或换源重建 episode 行之后，
   * 仍能按 Bangumi 集号把进度接回来（原来只认本地自增 id，行一换进度就归零）。
   * bangumi_progress 是与本地行解耦的账本，主键就是 bangumiEpisodeId。 */
  try {
    const epCols3 = db.prepare('PRAGMA table_info(episodes)').all().map(c => c.name);
    if (!epCols3.includes('bangumiEpisodeId')) {
      db.exec('ALTER TABLE episodes ADD COLUMN bangumiEpisodeId INTEGER');
      console.log('[数据库迁移] episodes 表新增字段: bangumiEpisodeId');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS bangumi_progress (
      bangumiEpisodeId INTEGER PRIMARY KEY,
      seriesId   INTEGER,
      episodeNo  INTEGER,
      position   REAL DEFAULT 0,
      duration   REAL DEFAULT 0,
      watched    INTEGER DEFAULT 0,
      updatedAt  INTEGER DEFAULT 0
    )`);
  } catch (e) { /* 表还不存在时忽略 */ }

  const actressColumns = db.prepare('PRAGMA table_info(actresses)').all();
  const actressFields = actressColumns.map(c => c.name);

  const addActressFields = [
    ['followed', 'INTEGER DEFAULT 0'],
    ['debutDate', 'TEXT DEFAULT ""'],
    ['bloodType', 'TEXT DEFAULT ""'],
    ['hobby', 'TEXT DEFAULT ""']
  ];

  for (const [name, def] of addActressFields) {
    if (!actressFields.includes(name)) {
      db.exec(`ALTER TABLE actresses ADD COLUMN ${name} ${def}`);
      console.log(`[数据库迁移] actresses 表新增字段: ${name}`);
    }
  }

  const tagColumns = db.prepare('PRAGMA table_info(tags)').all();
  const tagFields = tagColumns.map(c => c.name);

  const addTagFields = [
    ['movieCount', 'INTEGER DEFAULT 0'],
    ['hotScore', 'REAL DEFAULT 0']
  ];

  for (const [name, def] of addTagFields) {
    if (!tagFields.includes(name)) {
      db.exec(`ALTER TABLE tags ADD COLUMN ${name} ${def}`);
      console.log(`[数据库迁移] tags 表新增字段: ${name}`);
    }
  }

  // notifications 表字段迁移
  const notifColumns = db.prepare('PRAGMA table_info(notifications)').all();
  const notifFields = notifColumns.map(c => c.name);

  const addNotifFields = [
    ['cover', 'TEXT DEFAULT ""'],
    ['extra', 'TEXT DEFAULT ""']
  ];

  for (const [name, def] of addNotifFields) {
    if (!notifFields.includes(name)) {
      db.exec(`ALTER TABLE notifications ADD COLUMN ${name} ${def}`);
      console.log(`[数据库迁移] notifications 表新增字段: ${name}`);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS watch_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      movieId INTEGER NOT NULL,
      playTime INTEGER NOT NULL,
      duration REAL DEFAULT 0,
      FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
    )
  `);

  // 阅读时长统计表（漫画/小说）
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      movieId INTEGER NOT NULL,
      type TEXT DEFAULT 'comic',
      duration INTEGER DEFAULT 0,
      readDate INTEGER DEFAULT 0,
      FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
    )
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_reading_history_movie ON reading_history(movieId);
    CREATE INDEX IF NOT EXISTS idx_reading_history_date ON reading_history(readDate);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS search_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL,
      searchTime INTEGER NOT NULL,
      resultCount INTEGER DEFAULT 0
    )
  `);

  db.exec(`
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
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT DEFAULT 'info',
      title TEXT NOT NULL,
      content TEXT,
      url TEXT,
      read INTEGER DEFAULT 0,
      createdAt INTEGER DEFAULT 0
    );
  `);

  // ★ 新作监视去重：旧版 buildSeenSet 只看最近 100 条通知，同一部作品每轮扫描
  //   都会重新入库（实测 MKMP-758 重复 595 次，8772 条通知只有 195 部不同作品）。
  //   urlKey = 规范化后的作品 URL（javbus 同一部作品存在 /ABC-123 与
  //   /ABC-123_2026-09-20 两种形态，剥掉尾缀才能归一）。写入时在 JS 侧算好。
  //   存量重复在这里一次性清掉（同一「类型+urlKey+女优」保留最早一条）；
  //   女优维度保留：同一部多女优作品要在「只看她」筛选下对每位女优都可见。
  try { db.exec(`ALTER TABLE notifications ADD COLUMN urlKey TEXT`); } catch (e) { /* 列已存在 */ }
  try {
    const normUrlKey = (u) => String(u || '').trim().replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/\/$/, '');
    const getNotifActress = (extra) => {
      try { return JSON.parse(extra || '{}').actress || ''; } catch (e) { return ''; }
    };
    const backfillKey = db.prepare(`UPDATE notifications SET urlKey = ? WHERE id = ?`);
    for (const r of db.prepare(`SELECT id, url FROM notifications WHERE url IS NOT NULL AND url <> '' AND (urlKey IS NULL OR urlKey = '')`).all()) {
      backfillKey.run(normUrlKey(r.url), r.id);
    }
    const dupIds = [];
    const seenKeys = new Set();
    for (const r of db.prepare(`SELECT id, type, urlKey, extra FROM notifications WHERE urlKey IS NOT NULL AND urlKey <> '' ORDER BY id`).all()) {
      const key = `${r.type}|${r.urlKey}|${getNotifActress(r.extra)}`;
      if (seenKeys.has(key)) dupIds.push(r.id);
      else seenKeys.add(key);
    }
    if (dupIds.length) {
      const delDup = db.prepare(`DELETE FROM notifications WHERE id = ?`);
      db.transaction(() => { for (const id of dupIds) delDup.run(id); })();
      console.log(`[数据库] 通知去重：清除重复 ${dupIds.length} 条`);
    }
    db.exec(`
      DROP INDEX IF EXISTS idx_notifications_dedup;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup
        ON notifications(type, urlKey, COALESCE(json_extract(extra, '$.actress'), ''))
        WHERE urlKey IS NOT NULL AND urlKey <> '';
    `);
  } catch (e) {
    console.error('[数据库] 通知去重迁移失败:', e.message);
  }

  // 播放进度（续播）
  db.exec(`
    CREATE TABLE IF NOT EXISTS playback_progress (
      movieId INTEGER PRIMARY KEY,
      position REAL DEFAULT 0,
      duration REAL DEFAULT 0,
      updatedAt INTEGER DEFAULT 0,
      FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
    );
  `);

  /* 在线观看历史（站点解析播放）。
     独立于本地影片 watch_history：items 不一定是媒体库里的 movieId；
     以 sourceId + 单集 url 作为跨设备去重键，updatedAt 负责新旧写入合并。 */
  db.exec(`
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
    CREATE TABLE IF NOT EXISTS online_history_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  /* round73：漫画 / 小说的阅读进度（落库版）。
     ★ 为什么单独建表而不是往 movies 加字段、或复用 playback_progress：
       - 往 movies 加列：movies 已 37 字段，且 FTS 触发器 movies_fts_update 历史上出过
         「任何 UPDATE 都报 database disk image is malformed」的事故（db.js:108-173 的自愈逻辑）。
         独立表 **完全不碰 movies 任何列** ⇒ 零 FTS 交互、零索引重建风险。
       - 复用 playback_progress：它是 movieId 单列主键（一个 id 只能一行），
         position/duration 是「秒 / 比率」语义，且影视侧已有在线写路径。
         漫画要记页码、小说要记章节，三种异构进度语义不同。
     ★ 存绝对位置(cursor+total) 而不只存百分比：漫画会追更，文件 100 页→200 页后
       只存百分比会让昨天的 80% 漂移到 40% 的语义位置，用户看到进度条「倒退」。
     state: reading / done（shelved 为预留位，前端搁置态用） */
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_progress (
      movieId   INTEGER NOT NULL,
      kind      TEXT    NOT NULL,           -- comic / novel
      page      INTEGER DEFAULT 0,          -- 漫画：当前页(0-based)
      chapter   INTEGER DEFAULT 0,          -- 小说：当前章(0-based)
      position  INTEGER DEFAULT 0,          -- 小说：章内滚动偏移
      total     INTEGER DEFAULT 0,          -- 总页数 / 总章节数（前端上报，0=未知）
      percent   INTEGER DEFAULT 0,          -- 0-100 冗余，排序/筛选走它免遍历换算
      state     TEXT    DEFAULT 'reading',  -- reading / done / shelved
      manual    INTEGER DEFAULT 0,          -- 1=用户手动设过，自动规则不得改回
      startedAt INTEGER DEFAULT 0,          -- 首次开始阅读
      finishedAt INTEGER DEFAULT 0,         -- 标记读完的时刻（round74：「今日目标·本数」按天聚合靠它）
      updatedAt INTEGER DEFAULT 0,
      PRIMARY KEY (movieId, kind),
      FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_media_progress_state ON media_progress(kind, state);
    CREATE INDEX IF NOT EXISTS idx_media_progress_updated ON media_progress(kind, updatedAt DESC);
  `);

  /* round74：阅读目标（首页看板的「今日目标」= 时长 + 本数 两个独立目标）。
     ⚠️ 为什么存库而不是 config.json：config 每次 GET 都读盘、改一次就要热更内存单例，
        而目标是会频繁微调的数值（今天 10 分钟改成 15 分钟），走 DB 更干净也便于做历史。
     kind='daily' 时 scope=comic|novel|all（三个库可各设各的）。 */
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_goals (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      kind     TEXT    NOT NULL DEFAULT 'daily',
      scope    TEXT    NOT NULL DEFAULT 'all',   -- comic / novel / all
      minutes  INTEGER DEFAULT 10,               -- 每日分钟目标
      books    INTEGER DEFAULT 5,                -- 每日本数目标（读完几本算达标）
      updatedAt INTEGER DEFAULT 0,
      UNIQUE(kind, scope)
    );
  `);

  /* 2026-11：阅读书摘 / 划线（小说 + 漫画通用）。
     只存「用户选中并保存的原文」+ 可选 AI 解释/笔记；不存整章正文。
     source: manual=手动摘抄 / ai=AI 智能摘抄 / ask=划线提问留下的句子。 */
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_notes (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      movieId      INTEGER NOT NULL,
      kind         TEXT    NOT NULL DEFAULT 'novel',
      chapter      INTEGER DEFAULT 0,
      chapterTitle TEXT    DEFAULT '',
      quote        TEXT    NOT NULL,
      note         TEXT    DEFAULT '',
      source       TEXT    DEFAULT 'manual',
      createdAt    INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(movieId) REFERENCES movies(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_reading_notes_kind ON reading_notes(kind, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_reading_notes_movie ON reading_notes(movieId, kind, createdAt DESC);
  `);
  // 给历史行补 startedAt / finishedAt（SQLite ADD COLUMN 有 DEFAULT 限制，老表用 ALTER）
  try {
    const mpCols = db.prepare('PRAGMA table_info(media_progress)').all().map(c => c.name);
    if (!mpCols.includes('startedAt')) {
      db.exec('ALTER TABLE media_progress ADD COLUMN startedAt INTEGER DEFAULT 0');
      console.log('[数据库迁移] media_progress 表新增字段: startedAt');
    }
    if (!mpCols.includes('finishedAt')) {
      db.exec('ALTER TABLE media_progress ADD COLUMN finishedAt INTEGER DEFAULT 0');
      console.log('[数据库迁移] media_progress 表新增字段: finishedAt');
    }
  } catch (e) { /* 表还没建（首次 migrate 顺序）则忽略 */ }

  /* D5.1 自评打分 + 短评。
     rating：1~10 的整数，0 = 未评；shortComment：≤200 字的自评短评。
     漫画/小说（media_progress）与追番集数（episode_progress）各存一份。
     列名是写死的字面量，不接受任何外部输入参与 DDL。 */
  try {
    const mp2 = db.prepare('PRAGMA table_info(media_progress)').all().map(c => c.name);
    if (!mp2.includes('rating')) {
      db.exec('ALTER TABLE media_progress ADD COLUMN rating INTEGER DEFAULT 0');
      console.log('[数据库迁移] media_progress 表新增字段: rating');
    }
    if (!mp2.includes('shortComment')) {
      db.exec('ALTER TABLE media_progress ADD COLUMN shortComment TEXT DEFAULT ""');
      console.log('[数据库迁移] media_progress 表新增字段: shortComment');
    }
    if (!mp2.includes('ratedAt')) {
      db.exec('ALTER TABLE media_progress ADD COLUMN ratedAt INTEGER DEFAULT 0');
      console.log('[数据库迁移] media_progress 表新增字段: ratedAt');
    }
  } catch (e) { /* 表未建时忽略 */ }
  try {
    const ep4 = db.prepare('PRAGMA table_info(episode_progress)').all().map(c => c.name);
    if (!ep4.includes('rating')) {
      db.exec('ALTER TABLE episode_progress ADD COLUMN rating INTEGER DEFAULT 0');
      console.log('[数据库迁移] episode_progress 表新增字段: rating');
    }
    if (!ep4.includes('shortComment')) {
      db.exec('ALTER TABLE episode_progress ADD COLUMN shortComment TEXT DEFAULT ""');
      console.log('[数据库迁移] episode_progress 表新增字段: shortComment');
    }
    if (!ep4.includes('ratedAt')) {
      db.exec('ALTER TABLE episode_progress ADD COLUMN ratedAt INTEGER DEFAULT 0');
      console.log('[数据库迁移] episode_progress 表新增字段: ratedAt');
    }
  } catch (e) { /* 表未建时忽略 */ }

  /* D5.1 整部番的自评打分 + 短评（series 表从未做过 ALTER 迁移，这是第一组）。
     集数级评分在 episode_progress；整部番的「我给几分」必须单独存，
     不能借用第一集（否则用户评的是番、读回来的却是某一集）。
     列名写死字面量，不接受外部输入参与 DDL。 */
  try {
    const srCols = db.prepare('PRAGMA table_info(series)').all().map(c => c.name);
    if (!srCols.includes('myRating')) {
      db.exec('ALTER TABLE series ADD COLUMN myRating INTEGER DEFAULT 0');
      console.log('[数据库迁移] series 表新增字段: myRating');
    }
    if (!srCols.includes('myComment')) {
      db.exec('ALTER TABLE series ADD COLUMN myComment TEXT DEFAULT ""');
      console.log('[数据库迁移] series 表新增字段: myComment');
    }
    if (!srCols.includes('myRatedAt')) {
      db.exec('ALTER TABLE series ADD COLUMN myRatedAt INTEGER DEFAULT 0');
      console.log('[数据库迁移] series 表新增字段: myRatedAt');
    }
  } catch (e) { /* 表未建时忽略 */ }

  // 刮削失败记录（供一键重刮）
  db.exec(`
    CREATE TABLE IF NOT EXISTS scrape_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filePath TEXT UNIQUE NOT NULL,
      movieId INTEGER,
      type TEXT DEFAULT 'jav',
      reason TEXT DEFAULT '',
      failedAt INTEGER DEFAULT 0,
      retryCount INTEGER DEFAULT 0
    );
  `);

  // 网盘条目（星标 + 打开历史），一张表服务两个需求
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_items (
      fid TEXT PRIMARY KEY,
      name TEXT DEFAULT '',
      is_dir INTEGER DEFAULT 0,
      pdir_fid TEXT DEFAULT '0',
      size INTEGER DEFAULT 0,
      kind TEXT DEFAULT '',
      starred INTEGER DEFAULT 0,
      starred_at INTEGER DEFAULT 0,
      last_opened INTEGER DEFAULT 0,
      open_count INTEGER DEFAULT 0
    );
  `);

  /* ==================== round173 · 追番数据地基 ====================
     设计铁律（吸取 round73 的 FTS 事故教训）：
     1. **绝不 ALTER movies 加列**。movies 有 FTS5 外部内容表 + 触发器，历史加列
        撞出过「整表任何 UPDATE 都报 database disk image is malformed」。关联一律
        走新表自己的列（episodes.movieId），零 FTS 交互。
     2. 一部番 = series 一行；季 = seasons（多数番只有 1 季，seasonId 默认 1，
        不用 NULL，否则 SQLite UNIQUE(seriesId,seasonId,episodeNo) 对 NULL 失效）；
        集 = episodes，movieId 可空（本地有文件才挂，在线源无本地文件）。
     3. 追番清单 follows 与分集进度 episode_progress 都是独立表，主键即外键，
        一个番/一集只有一行，天然幂等。 */
  db.exec(`
    CREATE TABLE IF NOT EXISTS series (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      title         TEXT NOT NULL,
      originalTitle TEXT DEFAULT '',
      provider      TEXT DEFAULT '',        -- bangumi / anilist / tmdb / custom
      providerId    TEXT DEFAULT '',        -- 第三方条目 ID
      type          TEXT DEFAULT 'cartoon', -- cartoon(普通向) / anime(里番) / film ...
      overview      TEXT DEFAULT '',
      posterPath    TEXT DEFAULT '',        -- 本地缓存路径或远程 URL（追番侧独立，不复用 movies）
      airDate       TEXT DEFAULT '',        -- 首播日期 YYYY-MM-DD
      status        TEXT DEFAULT 'ongoing', -- ongoing / finished / upcoming
      episodeCount  INTEGER DEFAULT 0,      -- 总集数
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
      episodeNo INTEGER NOT NULL,           -- 第几集（0=OVA/特别篇）
      title     TEXT DEFAULT '',
      airDate   TEXT DEFAULT '',
      duration  REAL DEFAULT 0,
      movieId   INTEGER,                    -- 本地文件关联，可空；不设 FK 避免 FTS 侧连锁
      createdAt INTEGER DEFAULT 0,
      FOREIGN KEY(seriesId) REFERENCES series(id) ON DELETE CASCADE,
      UNIQUE(seriesId, seasonId, episodeNo)
    );

    CREATE TABLE IF NOT EXISTS follows (
      seriesId  INTEGER PRIMARY KEY,
      status    TEXT DEFAULT 'watching',    -- watching / planned / completed / dropped
      favorite  INTEGER DEFAULT 0,
      addedAt   INTEGER DEFAULT 0,
      updatedAt INTEGER DEFAULT 0,
      FOREIGN KEY(seriesId) REFERENCES series(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS episode_progress (
      episodeId INTEGER PRIMARY KEY,
      position  REAL DEFAULT 0,             -- 播放位置（秒）
      duration  REAL DEFAULT 0,
      watched   INTEGER DEFAULT 0,          -- 是否已看完
      skipOp    REAL DEFAULT 0,             -- 跳过片头结束位置（秒，0=不跳）
      skipEd    REAL DEFAULT 0,             -- 跳过片尾开始位置（秒，0=不跳）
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
    CREATE INDEX IF NOT EXISTS idx_episode_progress_updated ON episode_progress(updatedAt DESC);
  `);

  db.exec(`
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
  `);

  /* v6.9.5 · 在线阅读（在线书 / 网文）服务端进度 + 章节持久缓存。
     为什么不复用 media_progress：那张表主键是 (movieId, kind)，只有本地库里
     有记录的书才有 movieId；在线书的身份是「源 + 源站书籍地址」，不存在 movies 行。
     硬塞会造出 movieId=0 的孤儿行，还会被外键 CASCADE 语义污染。 */
  db.exec(`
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
  `);
}

migrate();
normalizePosterPaths();

// ========== 预编译语句 ==========

const upsertMovie = db.prepare(`
  INSERT INTO movies (
    filePath, fileName, type, avid, cleanName, fileSize, duration, width, height,
    tmdbId, title, originalTitle, overview, releaseDate, posterPath, localPosterPath,
    country, genres, producer, publisher, serial, director, score, source, lastScanTime,
    addedTime
  ) VALUES (
    @filePath, @fileName, COALESCE(@type, 'jav'), @avid, @cleanName, @fileSize, @duration, @width, @height,
    @tmdbId, @title, @originalTitle, @overview, @releaseDate, @posterPath, @localPosterPath,
    @country, @genres, @producer, @publisher, @serial, @director, @score, @source, @lastScanTime,
    COALESCE(@addedTime, strftime('%s', 'now') * 1000)
  ) ON CONFLICT(filePath) DO UPDATE SET
    type=COALESCE(@type, 'jav'),
    avid=@avid,
    cleanName=@cleanName,
    duration=@duration,
    width=@width,
    height=@height,
    tmdbId=@tmdbId,
    title=@title,
    originalTitle=@originalTitle,
    overview=@overview,
    releaseDate=@releaseDate,
    posterPath=CASE WHEN COALESCE(posterLocked, 0) = 1 THEN posterPath ELSE COALESCE(@posterPath, posterPath) END,
    localPosterPath=CASE WHEN COALESCE(posterLocked, 0) = 1 THEN localPosterPath ELSE COALESCE(@localPosterPath, localPosterPath) END,
    country=@country,
    genres=@genres,
    producer=@producer,
    publisher=@publisher,
    serial=@serial,
    director=@director,
    score=@score,
    source=@source,
    lastScanTime=@lastScanTime
`);

// 【新增】仅更新本地海报，单字段更新，不会触碰其他字段，海报下载接口优先调用
const updateLocalPoster = db.prepare(`
  UPDATE movies SET localPosterPath = @localPosterPath WHERE id = @id
`);

// 【round47】自动重命名后同步 filePath/fileName。
// 只动路径列，不碰 title 等被 FTS 触发器盯着的列，无 FTS 风险。
const updateMoviePath = db.prepare(`
  UPDATE movies SET filePath = @filePath, fileName = @fileName WHERE id = @id
`);

/**
 * 从 cleanName / title 里补匹配已存在女优（2026-09-21）
 * 刮削返回的 actresses 经常是空的或连体名，单靠它会导致大量影片无人可关联。
 * 规则：只关联「已存在」的女优，不新建条目 —— 不会引入新垃圾；
 *       长名(>=4)允许子串命中，短名要求独立 token，避免 '雫' 这类误伤。
 */
const getAllActressNames = db.prepare(`SELECT id, name FROM actresses WHERE length(name) >= 2`);
let _actressNameCache = null;
function linkActressesFromText(movieId, text) {
  if (!text) return 0;
  if (!_actressNameCache) _actressNameCache = getAllActressNames.all();
  const tokens = new Set(String(text).split(/[\s　]+/));
  let added = 0;
  for (const row of _actressNameCache) {
    const name = row.name;
    const hit = name.length >= 4 ? text.includes(name) : tokens.has(name);
    if (hit) {
      const r = addMovieActress.run(movieId, row.id);
      if (r.changes > 0) added++;
    }
  }
  return added;
}
// 女优表被外部修正后调一次，让缓存重新加载
function invalidateActressNameCache() { _actressNameCache = null; }

/**
 * 原子事务：写入影片+标签女优，要么全部成功，要么全部回滚
 * scanner扫描文件请调用这个函数，不要再分开 upsertMovie + updateMovieRelations
 */
const upsertMovieAndRelations = db.transaction((movieObj, { tags = [], actresses = [] }) => {
  upsertMovie.run(movieObj);
  const row = getMovieByPath.get(movieObj.filePath);
  if (!row) throw new Error('写入movie后无法读取记录');
  const movieId = row.id;

  removeMovieTags.run(movieId);

  // 【2026-09-21 修复】刮削没给到女优时，不再清空已有关联 ——
  // 此前每次增量扫描都会把人工/文本匹配补出的关联一并抹掉（1687→1016 的教训）。
  if (actresses.length > 0) {
    removeMovieActresses.run(movieId);
    for (const actressName of actresses) {
      if (!actressName || !actressName.trim()) continue;
      const name = actressName.trim();
      upsertActress.run({ name, originalName: name });
      const actress = getActressByName.get(name);
      if (actress) addMovieActress.run(movieId, actress.id);
    }
  }

  for (const tagName of tags) {
    if (!tagName || !tagName.trim()) continue;
    const name = tagName.trim();
    upsertTag.run({ name, category: 'genre' });
    const tag = getTagByName.get(name);
    if (tag) addMovieTag.run(movieId, tag.id);
  }

  // 无论刮削给没给，都用片名文本兜底补关联（只加不删）
  linkActressesFromText(movieId, movieObj.cleanName || movieObj.title || '');
  return movieId;
});

// ========== 影片查询 ==========
const getAllMovies = db.prepare(`SELECT * FROM movies ORDER BY hotScore DESC, lastScanTime DESC`);

const getMoviesByHot = db.prepare(`SELECT * FROM movies ORDER BY hotScore DESC, lastScanTime DESC LIMIT ? OFFSET ?`);

const getMoviesByRecent = db.prepare(`SELECT * FROM movies ORDER BY addedTime DESC, id DESC LIMIT ? OFFSET ?`);

const getMoviesByPlayCount = db.prepare(`SELECT * FROM movies ORDER BY playCount DESC, lastPlayTime DESC LIMIT ? OFFSET ?`);

const getMoviesByRelease = db.prepare(`SELECT * FROM movies ORDER BY releaseDate DESC, id DESC LIMIT ? OFFSET ?`);

const getUnwatchedMovies = db.prepare(`SELECT * FROM movies WHERE watched = 0 ORDER BY addedTime DESC LIMIT ? OFFSET ?`);

const getFavoriteMovies = db.prepare(`SELECT * FROM movies WHERE favorite = 1 ORDER BY hotScore DESC, lastScanTime DESC`);

const searchMovies = db.prepare(`
  SELECT * FROM movies
  WHERE title LIKE @kw OR fileName LIKE @kw OR originalTitle LIKE @kw OR avid LIKE @kw
  ORDER BY hotScore DESC, lastScanTime DESC
`);

/* round127：模糊搜索的候选投影 —— 只取参与匹配的文本列 + id，
 * 避免本已 2848 行、每行还带 overview/genres 的大表被整表 SELECT * 拉进内存。 */
const getMovieSearchKeys = db.prepare(`
  SELECT id, title, originalTitle, fileName, avid, cleanName
  FROM movies ORDER BY hotScore DESC, lastScanTime DESC
`);

const getMovieById = db.prepare(`SELECT * FROM movies WHERE id = ?`);
const getMovieByPath = db.prepare(`SELECT * FROM movies WHERE filePath = ?`);

const getMoviesByActress = db.prepare(`
  SELECT m.* FROM movies m
  JOIN movie_actress ma ON ma.movieId = m.id
  WHERE ma.actressId = ?
  ORDER BY m.releaseDate DESC, m.id DESC
`);

const getMoviesByTag = db.prepare(`
  SELECT m.* FROM movies m
  JOIN movie_tag mt ON mt.movieId = m.id
  WHERE mt.tagId = ?
  ORDER BY m.hotScore DESC, m.lastScanTime DESC
`);

function getMoviesByTags(tagIds) {
  if (!tagIds || !tagIds.length) return [];
  const placeholders = tagIds.map(() => '?').join(',');
  const stmt = db.prepare(`
    SELECT m.* FROM movies m
    JOIN movie_tag mt ON mt.movieId = m.id
    WHERE mt.tagId IN (${placeholders})
    GROUP BY m.id
    HAVING COUNT(DISTINCT mt.tagId) = ?
    ORDER BY m.hotScore DESC, m.lastScanTime DESC
  `);
  return stmt.all(...tagIds, tagIds.length);
}

const getSimilarMovies = db.prepare(`
  SELECT m.*, COUNT(mt2.tagId) as commonTags
  FROM movies m
  JOIN movie_tag mt2 ON mt2.movieId = m.id
  WHERE m.id != @movieId AND mt2.tagId IN (
    SELECT tagId FROM movie_tag WHERE movieId = @movieId
  )
  GROUP BY m.id
  ORDER BY commonTags DESC, m.hotScore DESC
  LIMIT @limit
`);

const getRandomMovies = db.prepare(`
  SELECT * FROM movies
  ORDER BY RANDOM()
  LIMIT ?
`);

/* ★ round81：随机池支持「先按类型抽」。
   原实现只有上面这一条 —— 调用方拿全表随机 N 条再在 JS 里按 type 过滤。
   全库 3987 条里只有 9 条小说，随机抽 160 条能命中的概率约 30%，
   实测连续 6 次请求 type=novel，返回条数是 0/0/1/0/0/1
   ⇒ 小说视图的「精选推荐」常年是空白区（用户眼里就是「这块没做」）。
   小众类型必须把类型条件下推进 SQL。 */
const getRandomMoviesTyped = db.prepare(`
  SELECT * FROM movies
  WHERE LOWER(COALESCE(type, 'jav')) = LOWER(?)
  ORDER BY RANDOM()
  LIMIT ?
`);

// ========== 播放记录 ==========
const updatePlayRecord = db.prepare(`
  UPDATE movies SET 
    playCount = playCount + 1, 
    lastPlayTime = @time, 
    watched = 1,
    hotScore = hotScore + 1
  WHERE id = @id
`);

const addWatchHistory = db.prepare(`
  INSERT INTO watch_history (movieId, playTime, duration) VALUES (?, ?, ?)
`);

const getWatchHistory = db.prepare(`
  SELECT wh.*, m.title, m.localPosterPath, m.avid, m.duration
  FROM watch_history wh
  JOIN movies m ON m.id = wh.movieId
  ORDER BY wh.playTime DESC
  LIMIT ? OFFSET ?
`);

// ========== 搜索历史 ==========
const addSearchHistory = db.prepare(`
  INSERT INTO search_history (keyword, searchTime, resultCount) VALUES (?, ?, ?)
`);

const getSearchHistory = db.prepare(`
  SELECT * FROM search_history
  ORDER BY searchTime DESC
  LIMIT ?
`);

const clearSearchHistory = db.prepare(`
  DELETE FROM search_history
`);

const toggleWatched = db.prepare(`
  UPDATE movies SET watched = 1 - watched WHERE id = ?
`);

// ========== 评分 & 备注 ==========
const updateRating = db.prepare(`
  UPDATE movies SET rating = @rating WHERE id = @id
`);

const updateNote = db.prepare(`
  UPDATE movies SET note = @note WHERE id = @id
`);

// ========== 收藏 ==========
const toggleFavorite = db.prepare(`
  UPDATE movies SET favorite = 1 - favorite WHERE id = ?
`);

// ========== 删除 ==========
const deleteMovieByPath = db.prepare(`DELETE FROM movies WHERE filePath = ?`);

// ========== 女优相关 ==========
const getAllActresses = db.prepare(`
  SELECT a.*, COUNT(ma.movieId) as movieCount
  FROM actresses a
  LEFT JOIN movie_actress ma ON ma.actressId = a.id
  GROUP BY a.id
  /* 不能写 ORDER BY movieCount：表里本身有同名列（旧缓存值），
     SQLite 会解析到表列而不是聚合别名，排序就废了（2026-09-22） */
  ORDER BY COUNT(ma.movieId) DESC, a.name
`);

const getFollowedActresses = db.prepare(`
  SELECT a.*, COUNT(ma.movieId) as movieCount 
  FROM actresses a
  LEFT JOIN movie_actress ma ON ma.actressId = a.id
  WHERE a.followed = 1
  GROUP BY a.id
  ORDER BY movieCount DESC, a.name
`);

const getActressById = db.prepare(`SELECT * FROM actresses WHERE id = ?`);
const getActressByName = db.prepare(`SELECT * FROM actresses WHERE name = ?`);

/**
 * 全库女优（供「所有女优新作监视」遍历用）
 * 按作品数降序 —— 先扫活跃女优，用户最先看到有价值的结果。
 * @param {number} limit 取多少位（0 = 全部）
 * @param {number} offset 跳过多少位（用于分片轮转，避免每次都从头部开始）
 */
const getActressesForMonitor = db.prepare(`
  SELECT a.id, a.name, a.avatar, a.followed, COUNT(ma.movieId) as movieCount
  FROM actresses a
  LEFT JOIN movie_actress ma ON ma.actressId = a.id
  WHERE length(a.name) >= 2
  GROUP BY a.id
  ORDER BY COUNT(ma.movieId) DESC, a.id ASC
  LIMIT @limit OFFSET @offset
`);

/** 有作品的漫画（供漫画新作监视遍历用） */
const getComicsForMonitor = db.prepare(`
  SELECT id, title, cleanName, fileName, avid, overview, type, addedTime
  FROM movies
  WHERE type = 'comic'
  ORDER BY (addedTime IS NULL OR addedTime = 0) ASC, addedTime DESC, id ASC
  LIMIT @limit OFFSET @offset
`);

const toggleActressFollow = db.prepare(`
  UPDATE actresses SET followed = 1 - followed WHERE id = ?
`);

const upsertActress = db.prepare(`
  INSERT INTO actresses (name, originalName)
  VALUES (@name, @originalName)
  ON CONFLICT(name) DO UPDATE SET originalName=COALESCE(@originalName, originalName)
`);

/**
 * 写入女优头像与档案（刮削结果）
 * 只覆盖「本次刮到的、非空」字段，绝不把已有值清空 ——
 * 某次刮削只拿到头像没拿到三围时，不能把上次刮到的三围抹掉。
 *
 * 注意 NULL 语义：SQLite 里 `NULL <> ''` 结果是 NULL（假），
 * 所以传 null/undefined 会自然落到 ELSE 分支保留旧值，这正是我们要的。
 * 但 better-sqlite3 不允许绑定 undefined，因此调用方统一用 '' 兜底。
 * 这里再包一层 JS 函数做归一化，避免任何 undefined 漏进来。
 */
const _updateActressProfileStmt = db.prepare(`
  UPDATE actresses SET
    avatar    = CASE WHEN @avatar   <> '' THEN @avatar   ELSE avatar   END,
    birthday  = CASE WHEN @birthday <> '' THEN @birthday ELSE birthday END,
    height    = CASE WHEN @height    > 0 THEN @height    ELSE height   END,
    bust      = CASE WHEN @bust     <> '' THEN @bust     ELSE bust     END,
    waist     = CASE WHEN @waist    <> '' THEN @waist    ELSE waist    END,
    hip       = CASE WHEN @hip      <> '' THEN @hip      ELSE hip      END,
    cup       = CASE WHEN @cup      <> '' THEN @cup      ELSE cup      END,
    hobby     = CASE WHEN @hobby    <> '' THEN @hobby    ELSE hobby    END
  WHERE name = @name
`);

function updateActressProfileRun(row) {
  return _updateActressProfileStmt.run({
    name: row.name,
    avatar: row.avatar || '',
    birthday: row.birthday || '',
    height: Number(row.height) || 0,
    bust: row.bust || '',
    waist: row.waist || '',
    hip: row.hip || '',
    cup: row.cup || '',
    hobby: row.hobby || '',
  });
}
// 暴露成与 prepare 结果同样的 .run() 形态，调用方无需改动
const updateActressProfile = { run: updateActressProfileRun };

const getActressesWithoutAvatar = db.prepare(`
  SELECT a.*, COUNT(ma.movieId) as movieCount
  FROM actresses a
  LEFT JOIN movie_actress ma ON ma.actressId = a.id
  WHERE (a.avatar IS NULL OR a.avatar = '')
    AND (@onlyWithMovies = 0 OR ma.movieId IS NOT NULL)
  GROUP BY a.id
  ORDER BY COUNT(ma.movieId) DESC, a.name
  LIMIT @limit
`);

/** 批量取一批女优档案（供前端演员库展示） */
function getActressProfilesByIds(ids) {
  if (!ids || !ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  return db.prepare(`SELECT * FROM actresses WHERE id IN (${ph})`).all(...ids);
}

/** 女优头像覆盖率统计 */
function getActressAvatarStats() {
  const r = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN avatar IS NOT NULL AND avatar <> '' THEN 1 ELSE 0 END) AS withAvatar,
      SUM(CASE WHEN birthday IS NOT NULL AND birthday <> '' THEN 1 ELSE 0 END) AS withBirthday
    FROM actresses
  `).get();
  return {
    total: r.total || 0,
    withAvatar: r.withAvatar || 0,
    withBirthday: r.withBirthday || 0,
  };
}

// ========== 标签相关 ==========
const getAllTags = db.prepare(`
  SELECT t.*, COUNT(mt.movieId) as movieCount
  FROM tags t
  LEFT JOIN movie_tag mt ON mt.tagId = t.id
  GROUP BY t.id
  /* 同上：用聚合表达式而不是歧义别名 */
  ORDER BY COUNT(mt.movieId) DESC, t.name
`);

const getTagById = db.prepare(`SELECT * FROM tags WHERE id = ?`);
const getTagByName = db.prepare(`SELECT * FROM tags WHERE name = ?`);

/* ============================================================
 * round168 · 五库标签作用域
 *
 * 设计：不迁移 tags 表（9310 部影片 / 4629 条关系，动表风险远大于收益）。
 *   「五个库各一套」在查询层实现 —— 用 movies.type 判定归属，
 *   同一个标签名在不同库里各自算独立计数、独立联想空间、独立可见性。
 *   ⇒ 好处：零迁移、可随时回滚；代价：同名标签跨库共用一条 tags 记录
 *     （真要独立命名空间再做一次迁移，届时才有必要）。
 * ============================================================ */
const TAG_LIB_TYPES = {
    film: ['film', 'cartoon'],   // 影视库（film 与 cartoon 合并为一个库口径）
    anime: ['anime'],            // 动漫库
    comic: ['comic'],            // 漫画库
    novel: ['novel'],            // 小说库
    jav: ['jav']                 // AV 库（成人，受右上角锁控制）
};
const TAG_LIB_ADULT = { jav: true };

const _tagStmtCache = new Map();
function _tagPrep(sql) {
    let s = _tagStmtCache.get(sql);
    if (!s) { s = db.prepare(sql); _tagStmtCache.set(sql, s); }
    return s;
}
/** 生成 type 作用域片段与参数（lib 为空/非法 ⇒ 不过滤） */
function _tagScope(lib) {
    const types = TAG_LIB_TYPES[lib];
    if (!types) return { sql: '', args: [] };
    return { sql: ` AND m.type IN (${types.map(() => '?').join(',')})`, args: types.slice() };
}

/**
 * 某库的标签列表。
 * ★ 只返回「在本库至少挂着 1 部作品」的标签 —— INNER JOIN 天然排除了 0 关系的幽灵标签。
 *   之前的 includeEmpty 参数是**假的**（JOIN 已经把它们滤掉，参数传了也没用），
 *   所以直接删掉，幽灵标签统一走 /prune-empty 那个出口，语义才不打架。
 */
function getTagsByLib(lib) {
    const sc = _tagScope(lib);
    /* ★ 不要写 HAVING movieCount >= ? / ORDER BY movieCount ——
     *   tags 表本身就有一个 movieCount 列（历史遗留、值已过期），
     *   SQLite 会优先把它当成列而不是聚合别名 ⇒ 列表只剩 7 条且顺序错乱。
     *   一律用聚合表达式 COUNT(m.id) 本体，别名只给前端看。 */
    const sql = `
        SELECT t.id, t.name, t.category, t.hotScore,
               COUNT(m.id) AS movieCount,
               COALESCE(SUM(CASE WHEN m.watched = 1 THEN 1 ELSE 0 END), 0) AS watchedCount,
               MAX(m.releaseDate) AS latestDate
        FROM tags t
        JOIN movie_tag mt ON mt.tagId = t.id
        JOIN movies m ON m.id = mt.movieId
        WHERE 1 = 1${sc.sql}
        GROUP BY t.id
        HAVING COUNT(m.id) >= 1
        ORDER BY COUNT(m.id) DESC, t.name ASC`;
    return _tagPrep(sql).all(...sc.args);
}

/** 某库的 Top 标签（修掉 getTopTags 写死 LIMIT 30 的问题） */
function getTopTagsByLib(lib, limit = 30) {
    const sc = _tagScope(lib);
    if (sc.sql) {
        const sql = `SELECT t.id, t.name, COUNT(m.id) AS movieCount
            FROM tags t
            JOIN movie_tag mt ON mt.tagId = t.id
            JOIN movies m ON m.id = mt.movieId
            WHERE 1 = 1${sc.sql}
            GROUP BY t.id
            ORDER BY COUNT(m.id) DESC
            LIMIT ?`;
        return _tagPrep(sql).all(...sc.args, limit);
    }
    const sqlAll = `SELECT t.id, t.name, COUNT(mt.movieId) AS movieCount
        FROM tags t JOIN movie_tag mt ON mt.tagId = t.id
        GROUP BY t.id ORDER BY COUNT(mt.movieId) DESC LIMIT ?`;
    return _tagPrep(sqlAll).all(limit);
}

/** 某个标签在指定库内的计数（详情页/卡片徽标用） */
function getTagCountInLib(tagId, lib) {
    const sc = _tagScope(lib);
    const sql = `SELECT COUNT(*) AS n FROM movie_tag mt JOIN movies m ON m.id = mt.movieId
        WHERE mt.tagId = ?${sc.sql}`;
    return _tagPrep(sql).get(tagId, ...sc.args).n || 0;
}

/** 轻量海报：只回 id + 一张海报路径（悬停预览专用，904KB → ~1KB） */
function getTagPosters(tagId, lib, limit = 6) {
    const sc = _tagScope(lib);
    const sql = `
        SELECT m.id, m.title, m.fileName,
               CASE WHEN m.localPosterPath IS NOT NULL AND m.localPosterPath <> ''
                    THEN m.localPosterPath ELSE m.posterPath END AS poster
        FROM movies m
        JOIN movie_tag mt ON mt.movieId = m.id
        WHERE mt.tagId = ?${sc.sql}
        ORDER BY m.hotScore DESC, m.lastScanTime DESC
        LIMIT ?`;
    return _tagPrep(sql).all(tagId, ...sc.args, limit)
        .filter(r => r.poster)
        .map(r => {
            /* ★★ 封面路径有两种形态，前端不能一视同仁（round172 实锤）：
             *   ① `cache/posters/<hash>.jpg`   → 走 /api/movie/poster/:hash（只在这个目录里找）
             *   ② `J:\manga\作品\xxx-poster.jpg` → 作品目录里的原图，**不在 cache 里**
             *   旧代码把 ② 也当 ①，只取 basename 去 cache 目录找 ⇒ 必然 400/404。
             *   实测漫画库 90 张墙图里 50 张破图（55.6%），全是这个原因。
             *   ⇒ 明确返回 kind，前端据此选接口。 */
            const p = String(r.poster);
            const isDisk = /^[A-Za-z]:[\\/]/.test(p);
            return { id: r.id, poster: p, kind: isDisk ? 'disk' : 'cache', title: r.title || r.fileName || '' };
        });
}

/** 系列键：把「_第03话」「_01卷」这类卷次差异抹平，用于同一标签下海报去重 */
function seriesKey(title) {
    let s = String(title || '');
    s = s.replace(/\.(pdf|epub|mobi|azw3|txt|cbz|cbr|zip|rar)$/i, '');
    s = s.replace(/[_ ]+\d{1,4}\s*(卷|话|話|章|回|期)?\s*$/g, '');
    s = s.replace(/\s*\d{1,4}\s*(卷|话|話|章|回|期)\s*$/g, '');
    s = s.replace(/[-_]\s*\d{1,4}\s*$/g, '');
    s = s.replace(/\s*第\s*\d{1,4}\s*[话話章回]\s*$/g, '');
    return s.trim().toLowerCase();
}

/** 某标签在某库内的影片（详情页代表作品 / 进入筛选结果） */
function getTagMovies(tagId, lib, limit = 0, offset = 0) {
    const sc = _tagScope(lib);
    const lim = limit > 0 ? ' LIMIT ? OFFSET ?' : '';
    const sql = `SELECT m.* FROM movies m JOIN movie_tag mt ON mt.movieId = m.id
        WHERE mt.tagId = ?${sc.sql} ORDER BY m.hotScore DESC, m.lastScanTime DESC${lim}`;
    const args = [tagId, ...sc.args];
    if (limit > 0) args.push(limit, offset);
    return _tagPrep(sql).all(...args);
}

/** 多标签组合筛选：mode='and'（同时包含全部）| 'or'（命中任一） */
function getTagsFilter(tagIds, lib, mode = 'and') {
    if (!tagIds || !tagIds.length) return [];
    const sc = _tagScope(lib);
    const ph = tagIds.map(() => '?').join(',');
    if (mode === 'or') {
        const sql = `SELECT m.* FROM movies m JOIN movie_tag mt ON mt.movieId = m.id
            WHERE mt.tagId IN (${ph})${sc.sql}
            GROUP BY m.id ORDER BY m.hotScore DESC, m.lastScanTime DESC`;
        return _tagPrep(sql).all(...tagIds, ...sc.args);
    }
    const sql = `SELECT m.* FROM movies m JOIN movie_tag mt ON mt.movieId = m.id
        WHERE mt.tagId IN (${ph})${sc.sql}
        GROUP BY m.id HAVING COUNT(DISTINCT mt.tagId) = ?
        ORDER BY m.hotScore DESC, m.lastScanTime DESC`;
    return _tagPrep(sql).all(...tagIds, ...sc.args, tagIds.length);
}

/** 某标签的年份分布（详情页柱状） */
function getTagYearHistogram(tagId, lib) {
    const sc = _tagScope(lib);
    const sql = `SELECT SUBSTR(m.releaseDate, 1, 4) AS year, COUNT(*) AS n
        FROM movies m JOIN movie_tag mt ON mt.movieId = m.id
        WHERE mt.tagId = ?${sc.sql} AND m.releaseDate IS NOT NULL AND LENGTH(m.releaseDate) >= 4
        GROUP BY year ORDER BY year ASC`;
    return _tagPrep(sql).all(tagId, ...sc.args).filter(r => /^\d{4}$/.test(r.year || ''));
}

/** 共现矩阵（思维空间的「结构关系」边）：同库内两个标签同时出现在一部作品上 */
function getTagCooccurrence(lib, minCo = 2) {
    const sc = _tagScope(lib);
    const sql = `SELECT a.tagId AS a, b.tagId AS b, COUNT(*) AS co
        FROM movie_tag a
        JOIN movie_tag b ON b.movieId = a.movieId AND b.tagId > a.tagId
        JOIN movies m ON m.id = a.movieId
        WHERE 1 = 1${sc.sql}
        GROUP BY a.tagId, b.tagId
        HAVING co >= ?`;
    return _tagPrep(sql).all(...sc.args, minCo);
}

/** 别名表（合并后保留的旧名） */
const getTagAliases = db.prepare(`SELECT tagId, aliasName FROM tag_alias`);
const getAliasesOfTag = db.prepare(`SELECT aliasName FROM tag_alias WHERE tagId = ?`);
const insertTagAlias = db.prepare(`INSERT OR IGNORE INTO tag_alias (tagId, aliasName) VALUES (?, ?)`);

const getMovieTags = db.prepare(`
  SELECT t.id, t.name, t.category FROM tags t
  JOIN movie_tag mt ON mt.tagId = t.id
  WHERE mt.movieId = ?
  ORDER BY t.name
`);

const getMovieActresses = db.prepare(`
  SELECT a.id, a.name, a.avatar, a.followed FROM actresses a
  JOIN movie_actress ma ON ma.actressId = a.id
  WHERE ma.movieId = ?
  ORDER BY a.name
`);

const upsertTag = db.prepare(`
  INSERT INTO tags (name, category)
  VALUES (@name, @category)
  ON CONFLICT(name) DO UPDATE SET category=COALESCE(@category, category)
`);

// ========== 统计相关 ==========
const getStats = db.prepare(`
  SELECT 
    COUNT(*) as totalMovies,
    COALESCE(SUM(fileSize), 0) as totalSize,
    COALESCE(SUM(duration), 0) as totalDuration,
    COALESCE(SUM(CASE WHEN watched = 1 THEN 1 ELSE 0 END), 0) as watchedCount,
    COALESCE(SUM(CASE WHEN favorite = 1 THEN 1 ELSE 0 END), 0) as favoriteCount,
    COALESCE(SUM(playCount), 0) as totalPlays,
    (SELECT COUNT(*) FROM actresses) as actressCount,
    (SELECT COUNT(*) FROM tags) as tagCount
  FROM movies
`);

// 按库类型统计（jav/anime/comic/novel）
const getStatsByType = db.prepare(`
  SELECT 
    COUNT(*) as totalMovies,
    COALESCE(SUM(fileSize), 0) as totalSize,
    COALESCE(SUM(duration), 0) as totalDuration,
    COALESCE(SUM(CASE WHEN watched = 1 THEN 1 ELSE 0 END), 0) as watchedCount,
    COALESCE(SUM(CASE WHEN favorite = 1 THEN 1 ELSE 0 END), 0) as favoriteCount,
    COALESCE(SUM(playCount), 0) as totalPlays,
    (SELECT COUNT(*) FROM actresses) as actressCount,
    (SELECT COUNT(*) FROM tags) as tagCount
  FROM movies WHERE type = ?
`);

const getStatsByProducer = db.prepare(`
  SELECT producer as name, COUNT(*) as count, COALESCE(SUM(fileSize), 0) as totalSize
  FROM movies 
  WHERE producer != '' AND producer IS NOT NULL
  GROUP BY producer
  ORDER BY count DESC
  LIMIT 20
`);

const getStatsByYear = db.prepare(`
  SELECT substr(releaseDate, 1, 4) as year, COUNT(*) as count
  FROM movies 
  WHERE releaseDate != '' AND releaseDate IS NOT NULL
  GROUP BY year
  ORDER BY year DESC
  LIMIT 20
`);

const getTopActresses = db.prepare(`
  SELECT a.id, a.name, a.avatar, COUNT(ma.movieId) as movieCount
  FROM actresses a
  JOIN movie_actress ma ON ma.actressId = a.id
  GROUP BY a.id
  ORDER BY movieCount DESC
  LIMIT 20
`);

const getTopTags = db.prepare(`
  SELECT t.id, t.name, COUNT(mt.movieId) as movieCount
  FROM tags t
  JOIN movie_tag mt ON mt.tagId = t.id
  GROUP BY t.id
  ORDER BY movieCount DESC
  LIMIT 30
`);

const getStatsByResolution = db.prepare(`
  SELECT 
    CASE 
      WHEN height >= 2160 THEN '4K (2160p)'
      WHEN height >= 1080 THEN '1080p (FHD)'
      WHEN height >= 720 THEN '720p (HD)'
      WHEN height >= 480 THEN '480p (SD)'
      ELSE '其他'
    END as resolution,
    COUNT(*) as count,
    SUM(fileSize) as totalSize
  FROM movies
  WHERE height > 0
  GROUP BY resolution
  ORDER BY count DESC
`);

const getStatsByDuration = db.prepare(`
  SELECT 
    CASE 
      WHEN duration >= 10800 THEN '3小时以上'
      WHEN duration >= 7200 THEN '2-3小时'
      WHEN duration >= 3600 THEN '1-2小时'
      WHEN duration >= 1800 THEN '30-60分钟'
      ELSE '30分钟以下'
    END as durationRange,
    COUNT(*) as count
  FROM movies
  WHERE duration > 0
  GROUP BY durationRange
  ORDER BY count DESC
`);

const getStatsByFormat = db.prepare(`
  SELECT 
    LOWER(SUBSTR(fileName, INSTR(fileName, '.') + 1)) as format,
    COUNT(*) as count,
    SUM(fileSize) as totalSize
  FROM movies
  WHERE fileName LIKE '%.%'
  GROUP BY format
  ORDER BY count DESC
`);

// ========== 通知 ==========
const getAllNotifications = db.prepare(`
  SELECT * FROM notifications ORDER BY createdAt DESC LIMIT 100
`);

// 全量通知行（新作监视去重 Set 用）：getAllNotifications 只取最近 100 条，
// 不足以判重。表有 120 天过期清理兜底，全表量级有限。
const getAllNotificationRows = db.prepare(`
  SELECT type, url, extra FROM notifications
`);

const getUnreadNotificationCount = db.prepare(`
  SELECT COUNT(*) as count FROM notifications WHERE read = 0
`);

// OR IGNORE：命中 idx_notifications_dedup 唯一索引的重复通知静默丢弃，
// 任何调用方（扫描器/手动接口）都不用再自己防重。
// urlKey 在写入侧规范化，与迁移回填共用同一规则。
const _addNotificationStmt = db.prepare(`
  INSERT OR IGNORE INTO notifications (type, title, content, url, cover, extra, urlKey, createdAt)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const addNotification = {
    run(type, title, content, url, cover, extra, createdAt) {
        const u = String(url || '').trim().replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/\/$/, '');
        return _addNotificationStmt.run(type, title, content, url || '', cover || '', extra || '', u, createdAt || 0);
    },
};

const markNotificationRead = db.prepare(`
  UPDATE notifications SET read = 1 WHERE id = ?
`);

const markAllNotificationsRead = db.prepare(`
  UPDATE notifications SET read = 1
`);

const deleteNotification = db.prepare(`
  DELETE FROM notifications WHERE id = ?
`);

// round85：站内信「一键清除」——整表清空（通知有 120 天过期清理兜底，全量删除无风险）
const deleteAllNotifications = db.prepare(`
  DELETE FROM notifications
`);

/**
 * 按类型取通知（新作页用）。
 * 时间过滤走 extra.releaseDate 不可靠，这里统一按 createdAt 过滤 + 分页。
 */
function getNotificationsByTypes(types, { since = 0, limit = 2000 } = {}) {
  const list = (types && types.length) ? types : null;
  const ph = list ? list.map(() => '?').join(',') : '';
  const sql = `
    SELECT * FROM notifications
    WHERE createdAt >= ?
      ${list ? `AND type IN (${ph})` : ''}
    ORDER BY createdAt DESC
    LIMIT ?
  `;
  const params = list ? [since, ...list, limit] : [since, limit];
  return db.prepare(sql).all(...params);
}

/**
 * 取某类通知里出现过的所有女优名（extra.actress），按最近出现时间排序。
 * 用于「顶部可点击女优名」。
 */
function getNotificationActresses(types, { since = 0, limit = 400 } = {}) {
  const list = (types && types.length) ? types : ['new_release'];
  const ph = list.map(() => '?').join(',');
  return db.prepare(`
    SELECT
      json_extract(extra, '$.actress') AS actress,
      json_extract(extra, '$.actressId') AS actressId,
      COUNT(*) AS count,
      MAX(createdAt) AS lastAt
    FROM notifications
    WHERE createdAt >= ?
      AND type IN (${ph})
      AND json_extract(extra, '$.actress') IS NOT NULL
      AND json_extract(extra, '$.actress') <> ''
    GROUP BY actress
    ORDER BY lastAt DESC
    LIMIT ?
  `).all(since, ...list, limit);
}

/** 清理某类型超过 N 天的旧通知，防止表无限膨胀 */
function pruneNotifications(types, beforeTs) {
  const list = (types && types.length) ? types : ['new_release'];
  const ph = list.map(() => '?').join(',');
  return db.prepare(`DELETE FROM notifications WHERE type IN (${ph}) AND createdAt < ?`).run(...list, beforeTs);
}

/** 按 id 取单条通知（封面自愈用） */
const getNotificationById = db.prepare(`SELECT * FROM notifications WHERE id = ?`);

/** 回写通知封面（封面自愈成功后调用，下次直接命中本地文件） */
const updateNotificationCover = db.prepare(`UPDATE notifications SET cover = ? WHERE id = ?`);

// ========== 标签 & 女优关联 ==========
const addMovieTag = db.prepare(`
  INSERT OR IGNORE INTO movie_tag (movieId, tagId) VALUES (?, ?)
`);

const addMovieActress = db.prepare(`
  INSERT OR IGNORE INTO movie_actress (movieId, actressId) VALUES (?, ?)
`);

const removeMovieTags = db.prepare(`DELETE FROM movie_tag WHERE movieId = ?`);
const removeMovieActresses = db.prepare(`DELETE FROM movie_actress WHERE movieId = ?`);

// ========== 播放进度（续播） ==========
const getPlaybackProgress = db.prepare(`SELECT * FROM playback_progress WHERE movieId = ?`);

const setPlaybackProgress = db.prepare(`
  INSERT INTO playback_progress (movieId, position, duration, updatedAt)
  VALUES (@movieId, @position, @duration, @updatedAt)
  ON CONFLICT(movieId) DO UPDATE SET
    position = @position,
    duration = @duration,
    updatedAt = @updatedAt
`);

const clearPlaybackProgress = db.prepare(`DELETE FROM playback_progress WHERE movieId = ?`);

const getAllPlaybackProgress = db.prepare(`SELECT movieId, position, duration FROM playback_progress`);

// ========== 刮削失败记录 ==========
const recordScrapeFailure = db.prepare(`
  INSERT INTO scrape_failures (filePath, movieId, type, reason, failedAt, retryCount)
  VALUES (@filePath, @movieId, @type, @reason, @failedAt, 0)
  ON CONFLICT(filePath) DO UPDATE SET
    movieId = @movieId,
    type = @type,
    reason = @reason,
    failedAt = @failedAt
`);

const clearScrapeFailure = db.prepare(`DELETE FROM scrape_failures WHERE filePath = ?`);

const getScrapeFailureByPath = db.prepare(`SELECT * FROM scrape_failures WHERE filePath = ?`);

const getAllScrapeFailures = db.prepare(`
  SELECT sf.*, m.title, m.fileName, m.avid, m.localPosterPath, m.posterPath, m.type as movieType,
         COALESCE(m.id, sf.movieId) AS movieId
  FROM scrape_failures sf
  LEFT JOIN movies m ON m.filePath = sf.filePath
  ORDER BY sf.failedAt DESC
`);

/* ===== round127：清掉「已经不存在」的刮削失败记录 =====
 * 用户原话：「刮削失败的功能页，就算是已经删除的内容也还是会在这里面展示，点击刷新也没有用」。
 * 失败记录是按 filePath 独立存的一张表，删片 / 移盘 / 清理目录都不会顺带清理它，
 * 而失败清单是 LEFT JOIN movies —— 影片没了，记录照样被列出来，刷新的只是重查。
 * 判死条件（任一）：
 *   ① 找不到同路径的影片，且记录里那个 movieId 在库里也已经不存在 ⇒ 指向的条目已被删；
 *   ② 没有任何 movieId 兜底、文件在磁盘上也不存在 ⇒ 拿不到元数据也重刮不了；
 *   ③ 影片行还在但文件确实没了（外接盘在线、路径可判定）⇒ 只剩一条僵尸记录。
 * ★ ③ 必须挂「盘是否在线」的闸：NAS / 移动硬盘掉线时 existsSync 对所有文件都是 false，
 *   不设闸就会在一次掉线后把整张失败表清空 —— 那是销毁数据，不是修 bug。
 * 反过来：库里有这部片（还能点开换封面）、或文件还在盘上（下次扫描还能重刮）的记录一律保留。 */
const _deleteScrapeFailureById = db.prepare(`DELETE FROM scrape_failures WHERE id = ?`);

/** 文件「确实被删」而不是「盘没挂」：只要最近一级存在的祖先目录能找到，就说明盘是在线的 */
function mediaRootReachable(filePath) {
  let dir;
  try { dir = path.dirname(filePath); } catch (e) { return false; }
  for (let i = 0; i < 64; i++) {
    let exists = false;
    try { exists = fs.existsSync(dir); } catch (e) { exists = false; }
    if (exists) return true;                     // 祖先目录在 ⇒ 盘在线，缺文件＝真删了
    const up = path.dirname(dir);
    if (up === dir) return false;                // 一路到根都不存在 ⇒ 盘没挂，别动
    dir = up;
  }
  return false;
}

function pruneDeadScrapeFailures() {
  let dead = [];
  try {
    const rows = db.prepare(`
      SELECT sf.id, sf.filePath, sf.movieId, m.id AS liveId
      FROM scrape_failures sf
      LEFT JOIN movies m ON m.filePath = sf.filePath
    `).all();
    for (const r of rows) {
      let exists = false;
      try { exists = !!r.filePath && fs.existsSync(r.filePath); } catch (e) { exists = false; }
      if (r.liveId) {
        /* 影片还在库里：只有「盘在线但文件没了」才判死（僵尸记录） */
        if (!exists && mediaRootReachable(r.filePath)) dead.push(r.id);
        continue;
      }
      if (r.movieId != null && r.movieId !== '') {
        dead.push(r.id);                                       // 指向的影片已被删除
        continue;
      }
      if (!exists) dead.push(r.id);
    }
    if (dead.length) {
      const tx = db.transaction(ids => { for (const id of ids) _deleteScrapeFailureById.run(id); });
      tx(dead);
      console.log(`[刮削失败] 清理失效记录 ${dead.length} 条`);
    }
  } catch (e) {
    console.log('[刮削失败] 清理失效记录失败:', e.message);
    dead = [];
  }
  return dead.length;
}

// ========== 工具函数 ==========
function updateMovieRelations(movieId, { tags = [], actresses = [] }) {
  const tx = db.transaction(() => {
    removeMovieTags.run(movieId);

    // 同上：刮削结果为空时保留已有关联，不做无谓的清空
    if (actresses.length > 0) {
      removeMovieActresses.run(movieId);
      for (const actressName of actresses) {
        if (!actressName || !actressName.trim()) continue;
        const name = actressName.trim();
        upsertActress.run({ name, originalName: name });
        const actress = getActressByName.get(name);
        if (actress) addMovieActress.run(movieId, actress.id);
      }
    }

    for (const tagName of tags) {
      if (!tagName || !tagName.trim()) continue;
      const name = tagName.trim();
      upsertTag.run({ name, category: 'genre' });
      const tag = getTagByName.get(name);
      if (tag) addMovieTag.run(movieId, tag.id);
    }

    // 片名文本兜底补关联（只加不删）
    const mv = getMovieById.get(movieId);
    if (mv) linkActressesFromText(movieId, mv.cleanName || mv.title || '');
  });
  tx();
}

function recalcHotScore(movieId) {
  const movie = getMovieById.get(movieId);
  if (!movie) return;

  const now = Date.now();
  const daysSinceLastPlay = movie.lastPlayTime
    ? (now - movie.lastPlayTime) / (1000 * 60 * 60 * 24)
    : 999;

  let score = 0;
  score += movie.playCount || 0;
  if (daysSinceLastPlay <= 7) score += 5;
  else if (daysSinceLastPlay <= 30) score += 2;
  if (movie.favorite) score += 3;
  score += (movie.rating || 0) * 2;
  score += (movie.score || 0) * 1;

  db.prepare('UPDATE movies SET hotScore = ? WHERE id = ?').run(score, movieId);
  return score;
}

function recalcAllHotScores() {
  const movies = getAllMovies.all();
  let count = 0;
  for (const m of movies) {
    recalcHotScore(m.id);
    count++;
  }
  console.log(`[热度计算] 已更新 ${count} 部影片热度`);
  return count;
}


// ========== 网盘星标 / 打开历史 ==========
const starCloudStmt = db.prepare(`
  INSERT INTO cloud_items (fid, name, is_dir, pdir_fid, size, kind, starred, starred_at)
  VALUES (@fid, @name, @is_dir, @pdir_fid, @size, @kind, 1, @now)
  ON CONFLICT(fid) DO UPDATE SET
    name=@name, is_dir=@is_dir, pdir_fid=@pdir_fid, size=@size, kind=@kind,
    starred=1, starred_at=@now
`);
const touchCloudStmt = db.prepare(`
  INSERT INTO cloud_items (fid, name, is_dir, pdir_fid, size, kind, last_opened, open_count)
  VALUES (@fid, @name, @is_dir, @pdir_fid, @size, @kind, @now, 1)
  ON CONFLICT(fid) DO UPDATE SET
    name=@name, is_dir=@is_dir, pdir_fid=@pdir_fid, size=@size, kind=@kind,
    last_opened=@now, open_count=open_count+1
`);

function starCloudItem(item) {
  starCloudStmt.run({
    fid: String(item.fid), name: item.name || '', is_dir: item.is_dir ? 1 : 0,
    pdir_fid: String(item.pdir_fid || '0'), size: Number(item.size) || 0,
    kind: item.kind || '', now: Date.now()
  });
}
function unstarCloudItem(fid) {
  db.prepare('UPDATE cloud_items SET starred=0 WHERE fid=?').run(String(fid));
}
function isCloudItemStarred(fid) {
  const r = db.prepare('SELECT starred FROM cloud_items WHERE fid=?').get(String(fid));
  return !!(r && r.starred);
}
function getStarredCloudItems(kind) {
  return db.prepare(`
    SELECT * FROM cloud_items WHERE starred=1 AND (@kind='' OR kind=@kind)
    ORDER BY starred_at DESC LIMIT 200
  `).all({ kind: kind || '' });
}
function touchCloudItem(item) {
  touchCloudStmt.run({
    fid: String(item.fid), name: item.name || '', is_dir: item.is_dir ? 1 : 0,
    pdir_fid: String(item.pdir_fid || '0'), size: Number(item.size) || 0,
    kind: item.kind || '', now: Date.now()
  });
}
function getRecentCloudItems(kind, limit = 30) {
  return db.prepare(`
    SELECT * FROM cloud_items WHERE last_opened>0 AND (@kind='' OR kind=@kind)
    ORDER BY last_opened DESC LIMIT @limit
  `).all({ kind: kind || '', limit: Number(limit) || 30 });
}

/* ★ round27：对外暴露「带 FTS 自愈」的写入。
 * 扫描 / 重新刮削都走这个入口 —— 库的 FTS 影子表一坏，原来会让**所有新片写不进去**
 * （片名永远停在番号、新片永远补不上标题），现在会自动重建索引再重试一次。 */
function upsertMovieAndRelationsHealed(movieObj, relations) {
  return withFtsHeal(() => upsertMovieAndRelations(movieObj, relations), '扫描写入');
}

module.exports = {
  db,
  // FTS 自愈（2026-09-25 round27）
  rebuildFts,
  ftsIsWritable,
  withFtsHeal,
  isMalformedError,
  upsertMovieAndRelations: upsertMovieAndRelationsHealed,
  _rawUpsertMovieAndRelations: upsertMovieAndRelations,
  _linkActressesFromText: linkActressesFromText,
  _invalidateActressNameCache: invalidateActressNameCache,
  updateLocalPoster,
  updateMoviePath,
  // 影片相关
  upsertMovie,
  getAllMovies,
  getMoviesByHot,
  getMoviesByRecent,
  getMoviesByPlayCount,
  getMoviesByRelease,
  getUnwatchedMovies,
  getFavoriteMovies,
  searchMovies,
  getMovieSearchKeys,
  getMovieById,
  getMovieByPath,
  getMoviesByActress,
  getMoviesByTag,
  getMoviesByTags,
  getSimilarMovies,
  getRandomMovies,
  getRandomMoviesTyped,
  updatePlayRecord,
  addWatchHistory,
  getWatchHistory,
  toggleWatched,
  updateRating,
  updateNote,
  toggleFavorite,
  deleteMovieByPath,
  // 搜索历史
  addSearchHistory,
  getSearchHistory,
  clearSearchHistory,
  // 女优相关
  getAllActresses,
  getFollowedActresses,
  getActressById,
  getActressByName,
  toggleActressFollow,
  upsertActress,
  updateActressProfile,
  getActressesWithoutAvatar,
  getActressProfilesByIds,
  getActressAvatarStats,
  getActressesForMonitor,
  getComicsForMonitor,
  // 标签相关
  getAllTags,
  getTagById,
  getTagByName,
  getMovieTags,
  getMovieActresses,
  upsertTag,
  addMovieTag,
  addMovieActress,
  removeMovieTags,
  removeMovieActresses,
  // 统计相关
  getStats,
  getStatsByType,
  getStatsByProducer,
  getStatsByYear,
  getTopActresses,
  getTopTags,
  // round168 · 五库标签作用域
  TAG_LIB_TYPES,
  TAG_LIB_ADULT,
  getTagsByLib,
  getTopTagsByLib,
  getTagCountInLib,
  getTagPosters,
  seriesKey,
  getTagMovies,
  getTagsFilter,
  getTagYearHistogram,
  getTagCooccurrence,
  getTagAliases,
  getAliasesOfTag,
  insertTagAlias,
  getStatsByResolution,
  getStatsByDuration,
  getStatsByFormat,
  // 通知
  getAllNotifications,
  getAllNotificationRows,
  getUnreadNotificationCount,
  addNotification,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  getNotificationsByTypes,
  getNotificationActresses,
  pruneNotifications,
  getNotificationById,
  updateNotificationCover,
  // 播放进度
  getPlaybackProgress,
  setPlaybackProgress,
  clearPlaybackProgress,
  getAllPlaybackProgress,
  // 刮削失败
  recordScrapeFailure,
  pruneDeadScrapeFailures,
  clearScrapeFailure,
  getScrapeFailureByPath,
  getAllScrapeFailures,
  // 网盘星标 / 历史
  starCloudItem,
  unstarCloudItem,
  isCloudItemStarred,
  getStarredCloudItems,
  touchCloudItem,
  getRecentCloudItems,
  // 工具函数
  updateMovieRelations,
  recalcHotScore,
  recalcAllHotScores
};
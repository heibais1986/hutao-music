-- 访问日志表结构（对应 Node 版 access-log.js 落盘的 access.json）
-- 设计差异说明：Workers 是多 isolate 无常驻进程，无法像 Node 版那样整份覆盖写 JSON，
-- 因此改为「增量累加」模型：每个 isolate 只上报自己窗口内的增量，数据库端累加合并。

-- 访问者维度聚合表：ip 为主键，requests 由各 isolate 增量累加（ON CONFLICT 相加），
-- 设备/网络等画像字段取最近一次非空值覆盖
CREATE TABLE IF NOT EXISTS access_stats (
  ip         TEXT PRIMARY KEY,
  requests   INTEGER NOT NULL DEFAULT 0,
  first_seen TEXT,
  last_seen  TEXT,
  geo        TEXT DEFAULT '',
  isp        TEXT DEFAULT '',
  network    TEXT DEFAULT '',
  device     TEXT DEFAULT '',
  os         TEXT DEFAULT '',
  browser    TEXT DEFAULT '',
  updated_at TEXT
);

-- 路径访问计数表：与 stats 分表的原因是 paths 若存 JSON 只能整包覆盖，
-- 多 isolate 并发写会互相丢计数；拆成行后同样走增量累加，语义清晰
CREATE TABLE IF NOT EXISTS access_paths (
  ip       TEXT NOT NULL,
  path_key TEXT NOT NULL,           -- 形如 "GET /api/search" 的路径键
  count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, path_key)
);

CREATE INDEX IF NOT EXISTS idx_access_stats_last_seen ON access_stats (last_seen DESC);

-- lx 动态音源脚本表：每日定时从 pdone/lx-music-source 拉取的社区音源脚本
-- 单行表（id 恒为 1），更新失败时保留当前可用版本，不做破坏性覆盖
CREATE TABLE IF NOT EXISTS lx_source (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  name       TEXT NOT NULL,
  version    TEXT NOT NULL,
  script     TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  status     TEXT NOT NULL
);

-- ===== 账号体系与云端收藏（注册登录 / 换设备同步）=====
-- 部署前需对线上 D1 执行一次本文件（全部为 CREATE IF NOT EXISTS，可重复执行）：
--   npx wrangler d1 execute hutao-music --remote --file=worker/schema.sql

-- 用户表：只存用户名与 PBKDF2 派生值，不存明文密码、邮箱或手机号
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

-- 会话表：只存 token 的 SHA-256，token 明文仅在客户端持有
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- 收藏表：每用户每首歌一行。删除以墓碑 deleted=1 保留，避免换设备后复活。
-- ts 为最后变更毫秒时间戳，服务端按 LWW 规则合并多设备上传。
CREATE TABLE IF NOT EXISTS favorites (
  user_id   TEXT NOT NULL,
  song_id   TEXT NOT NULL,
  song_json TEXT NOT NULL DEFAULT '',
  ts        INTEGER NOT NULL,
  deleted   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, song_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_user_ts ON favorites (user_id, ts DESC);

-- ===== 收藏歌曲的云端音频副本 =====
-- 用户收藏时由服务端代抓一份音频写入 R2，之后播放/下载都走这份副本，
-- 不再依赖会过期的第三方直链。按 (user_id, song_id, quality) 唯一去重：
-- 同一账号换设备、或重复收藏同一首歌，都复用同一份副本。
CREATE TABLE IF NOT EXISTS audio_files (
  audio_key    TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  song_id      TEXT NOT NULL,
  platform     TEXT NOT NULL DEFAULT '',
  quality      TEXT NOT NULL DEFAULT 'standard',
  title        TEXT NOT NULL DEFAULT '',
  artist       TEXT NOT NULL DEFAULT '',
  file_name    TEXT NOT NULL,
  content_type TEXT NOT NULL,
  r2_key       TEXT NOT NULL,
  size         INTEGER NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_audio_user_song_q ON audio_files (user_id, song_id, quality);
CREATE INDEX IF NOT EXISTS idx_audio_user ON audio_files (user_id);

-- ===== 听歌识曲每日次数 =====
-- 按天（UTC 日期，与 Workers AI 每日额度的重置时刻一致）累计识别次数，
-- 用来限制每天消耗的 Workers AI 额度，超过上限后 /api/recognize 返回 429。
-- 识曲接口首次被调用时发现表不存在也会自动按本语句建表，这里保留一份作为表结构的完整记录。
CREATE TABLE IF NOT EXISTS recognize_usage (
  day   TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

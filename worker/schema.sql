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

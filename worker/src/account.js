// Cloudflare Workers 端账号与收藏接口：D1 存储 + Hono 路由。
// 与 server/routes/account.js 使用同一套 shared/account-core.js 核心，
// 保证两端密码哈希、校验与 LWW 合并规则完全一致。
import {
  hashPassword, verifyPassword, validateUsername, validatePassword,
  normalizeUsername, randomHex, sha256Hex, SESSION_TTL_MS,
  PBKDF2_ITERATIONS, SALT_BYTES, KEY_BYTES,
  sanitizeRecords, mergeRecords
} from '../../shared/account-core.js'

const ok = (c, data) => c.json({ code: 200, data })
const fail = (c, status, message) => c.json({ code: status, message }, status)

function parseBearer(c) {
  // 用字符串前缀判定而非正则，规避不同运行时对转义的处理差异
  const h = String(c.req.header('authorization') || '').trim()
  const prefix = 'Bearer'
  if (h.length <= prefix.length || h.slice(0, prefix.length).toLowerCase() !== 'bearer') return ''
  return h.slice(prefix.length).trim()
}

async function findUserByName(db, username) {
  return await db.prepare('SELECT id, username, password_hash FROM users WHERE username = ?1')
    .bind(username).first() || null
}

async function findUserById(db, id) {
  return await db.prepare('SELECT id, username FROM users WHERE id = ?1')
    .bind(id).first() || null
}

async function createUser(db, username, passwordHash) {
  const id = randomHex(16)
  const createdAt = new Date().toISOString()
  try {
    await db.prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?1, ?2, ?3, ?4)')
      .bind(id, username, passwordHash, createdAt).run()
    return { id, username }
  } catch {
    // username 上的 UNIQUE 约束冲突
    return null
  }
}

async function issueToken(db, user) {
  const token = randomHex()
  const now = Date.now()
  await db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(await sha256Hex(token), user.id, now + SESSION_TTL_MS, new Date(now).toISOString()).run()
  return token
}

// 导出供音频缓存等其它路由复用：无 token / token 失效 / 用户不存在均返回 null
export async function requireUser(c) {
  const db = c.env.DB
  if (!db) return null
  const token = parseBearer(c)
  if (!token) return null
  const tokenHash = await sha256Hex(token)
  const session = await db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?1')
    .bind(tokenHash).first()
  if (!session) return null
  if (Number(session.expires_at) <= Date.now()) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(tokenHash).run()
    return null
  }
  return await findUserById(db, session.user_id)
}

async function readFavorites(db, userId) {
  const { results } = await db.prepare(
    'SELECT song_id, song_json, ts, deleted FROM favorites WHERE user_id = ?1'
  ).bind(userId).all()
  return (results || []).map(r => {
    let song = null
    if (!r.deleted) {
      try { song = JSON.parse(r.song_json || 'null') } catch { song = null }
    }
    return { id: r.song_id, song, ts: Number(r.ts), deleted: !!r.deleted }
  })
}

async function writeFavorites(db, userId, records) {
  // D1 单条 batch 受 SQL 变量数上限约束，按 150 条一组拆分。
  // 先清空再写入，merged 已是权威全量；若中途失败，下次同步会带上全量记录自动修复。
  await db.prepare('DELETE FROM favorites WHERE user_id = ?1').bind(userId).run()
  for (let i = 0; i < records.length; i += 150) {
    const chunk = records.slice(i, i + 150)
    const stmts = chunk.map(r => db.prepare(
      'INSERT INTO favorites (user_id, song_id, song_json, ts, deleted) VALUES (?1, ?2, ?3, ?4, ?5)'
    ).bind(userId, r.id, r.song ? JSON.stringify(r.song) : '', Math.floor(r.ts), r.deleted ? 1 : 0))
    await db.batch(stmts)
  }
}

export function registerAccountRoutes(app) {
  app.post('/api/auth/register', async (c) => {
    if (!c.env.DB) return fail(c, 500, '数据库未配置')
    let body
    try { body = await c.req.json() } catch { return fail(c, 400, '请求格式错误') }
    const username = normalizeUsername(body?.username)
    const password = String(body?.password ?? '')
    const err = validateUsername(username) || validatePassword(password)
    if (err) return fail(c, 400, err)
    if (await findUserByName(c.env.DB, username)) return fail(c, 409, '该用户名已被注册')
    const passwordHash = await hashPassword(password)
    const user = await createUser(c.env.DB, username, passwordHash)
    if (!user) return fail(c, 409, '该用户名已被注册')
    return ok(c, { token: await issueToken(c.env.DB, user), user })
  })

  app.post('/api/auth/login', async (c) => {
    if (!c.env.DB) return fail(c, 500, '数据库未配置')
    let body
    try { body = await c.req.json() } catch { return fail(c, 400, '请求格式错误') }
    const username = normalizeUsername(body?.username)
    const password = String(body?.password ?? '')
    const user = await findUserByName(c.env.DB, username)
    // 用户名不存在时也做一次等量 PBKDF2 运算，避免通过响应耗时枚举已注册用户名
    const dummy = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${'0'.repeat(SALT_BYTES * 2)}$${'0'.repeat(KEY_BYTES * 2)}`
    const matched = await verifyPassword(password, user?.password_hash || dummy)
    if (!user || !matched) return fail(c, 401, '用户名或密码错误')
    return ok(c, { token: await issueToken(c.env.DB, user), user: { id: user.id, username: user.username } })
  })

  app.get('/api/auth/me', async (c) => {
    const user = await requireUser(c)
    if (!user) return fail(c, 401, '未登录或登录已过期')
    return ok(c, { user: { id: user.id, username: user.username } })
  })

  app.post('/api/auth/logout', async (c) => {
    const token = parseBearer(c)
    if (token && c.env.DB) {
      await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await sha256Hex(token)).run()
    }
    return ok(c, { ok: true })
  })

  app.get('/api/favorites', async (c) => {
    const user = await requireUser(c)
    if (!user) return fail(c, 401, '未登录或登录已过期')
    return ok(c, { records: sanitizeRecords(await readFavorites(c.env.DB, user.id)) })
  })

  app.put('/api/favorites', async (c) => {
    let body
    try { body = await c.req.json() } catch { return fail(c, 400, '请求格式错误') }
    if (!Array.isArray(body?.records)) return fail(c, 400, 'records 必须是数组')
    const user = await requireUser(c)
    if (!user) return fail(c, 401, '未登录或登录已过期')
    const incoming = sanitizeRecords(body.records)
    const existing = await readFavorites(c.env.DB, user.id)
    const merged = mergeRecords(existing, incoming)
    await writeFavorites(c.env.DB, user.id, merged)
    return ok(c, { records: merged })
  })
}

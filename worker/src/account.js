// Cloudflare Workers 端账号与收藏接口：D1 存储 + Hono 路由。
// 与 server/routes/account.js 使用同一套 shared/account-core.js 核心，
// 保证两端密码哈希、校验与 LWW 合并规则完全一致。
import {
  hashPassword, verifyPassword, validateUsername, validatePassword,
  normalizeUsername, randomHex, sha256Hex, SESSION_TTL_MS,
  PBKDF2_ITERATIONS, SALT_BYTES, KEY_BYTES,
  sanitizeRecords, mergeRecords
} from '../../shared/account-core.js'
// 登录/注册限流（进程内滑动窗口，与 Node 版共用；生产再叠加 CF Rate Limiting 规则）
import { createRateLimiter, LOGIN_LIMIT, REGISTER_LIMIT } from '../../shared/rate-limit.js'

const loginLimiter = createRateLimiter(LOGIN_LIMIT)
const registerLimiter = createRateLimiter(REGISTER_LIMIT)

// 客户端 IP：Cloudflare 边缘注入的 CF-Connecting-IP 不可伪造，优先用它
function clientIp(c) {
  return c.req.header('cf-connecting-ip')
    || (c.req.header('x-forwarded-for') || '').split(',')[0].trim()
    || 'unknown'
}

// 限流拒绝响应：429 + Retry-After，文案告知等待分钟数
function tooMany(c, retryAfterSec) {
  c.header('Retry-After', String(retryAfterSec))
  return fail(c, 429, `尝试过于频繁，请 ${Math.ceil(retryAfterSec / 60)} 分钟后再试`)
}

const ok = (c, data) => c.json({ code: 200, data })
const fail = (c, status, message) => c.json({ code: status, message }, status)

function parseBearer(c) {
  // 用字符串前缀判定而非正则，规避不同运行时对转义的处理差异
  const h = String(c.req.header('authorization') || '').trim()
  const prefix = 'Bearer'
  if (h.length <= prefix.length || h.slice(0, prefix.length).toLowerCase() !== 'bearer') return ''
  return h.slice(prefix.length).trim()
}

// 按规范化（小写）用户名查询全部匹配账号：新账号存的已是小写，
// 存量混合大小写账号靠 lower() 匹配兼容；极端情况下存量有 Alice 与 alice
// 两个账号时返回两行，登录时逐个验密码、命中哪个进哪个
async function findUsersByName(db, username) {
  const { results } = await db.prepare(
    'SELECT id, username, password_hash FROM users WHERE lower(username) = ?1'
  ).bind(username).all()
  return results || []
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
    // 注册限流按 IP 计数（含成功注册），防批量注册刷云端音频配额
    const regKey = `register:${clientIp(c)}`
    const regCheck = registerLimiter.check(regKey)
    if (regCheck.limited) return tooMany(c, regCheck.retryAfterSec)
    registerLimiter.hit(regKey)
    if ((await findUsersByName(c.env.DB, username)).length) return fail(c, 409, '该用户名已被注册')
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
    // 登录限流按 IP+用户名计失败次数，成功后清除；锁定期间连正确密码也拒绝，
    // 避免攻击者借「猜对了」的响应差异继续探测
    const loginKey = `login:${clientIp(c)}:${username}`
    const loginCheck = loginLimiter.check(loginKey)
    if (loginCheck.limited) return tooMany(c, loginCheck.retryAfterSec)
    const candidates = await findUsersByName(c.env.DB, username)
    // 用户名不存在时也做一次等量 PBKDF2 运算，避免通过响应耗时枚举已注册用户名；
    // 存量同名多账号时逐个验密码，命中哪个进哪个
    const dummy = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${'0'.repeat(SALT_BYTES * 2)}$${'0'.repeat(KEY_BYTES * 2)}`
    let user = null
    if (!candidates.length) {
      await verifyPassword(password, dummy)
    } else {
      for (const cand of candidates) {
        if (await verifyPassword(password, cand.password_hash)) { user = cand; break }
      }
    }
    if (!user) {
      loginLimiter.hit(loginKey)
      return fail(c, 401, '用户名或密码错误')
    }
    loginLimiter.reset(loginKey)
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
    // 取消收藏的歌曲同步删除云端音频副本，释放配额并防止循环收藏刷满 R2。
    // 墓碑记录会长期保留，这里按墓碑清理是幂等的（删过之后查不到行）
    const deletedIds = merged.filter(r => r.deleted).map(r => r.id)
    if (deletedIds.length && c.env.DOWNLOADS) {
      try {
        for (let i = 0; i < deletedIds.length; i += 50) {
          const chunk = deletedIds.slice(i, i + 50)
          const placeholders = chunk.map((_, j) => `?${j + 2}`).join(',')
          const { results } = await c.env.DB.prepare(
            `SELECT audio_key, r2_key FROM audio_files WHERE user_id = ?1 AND song_id IN (${placeholders})`
          ).bind(user.id, ...chunk).all()
          for (const row of results || []) {
            await c.env.DOWNLOADS.delete(row.r2_key).catch(() => {})
            await c.env.DB.prepare('DELETE FROM audio_files WHERE audio_key = ?1').bind(row.audio_key).run()
          }
        }
      } catch { /* 清理失败不阻塞收藏同步，下次同步会重试 */ }
    }
    return ok(c, { records: merged })
  })
}

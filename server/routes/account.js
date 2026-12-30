// Express 端账号与收藏接口。
// 路由契约与 worker/src/account.js 完全一致，前端一套代码可同时对接两个后端。
import { Router } from 'express'
import {
  hashPassword, verifyPassword, validateUsername, validatePassword,
  normalizeUsername, randomHex, sha256Hex, SESSION_TTL_MS,
  PBKDF2_ITERATIONS, SALT_BYTES, KEY_BYTES, sanitizeRecords
} from '../../shared/account-core.js'
import * as store from '../account-store.js'
// 登录/注册限流（进程内滑动窗口，与 Worker 版共用）
import { createRateLimiter, LOGIN_LIMIT, REGISTER_LIMIT } from '../../shared/rate-limit.js'
// 取消收藏时清理云端音频副本
import * as audioStore from '../audio-store.js'

const loginLimiter = createRateLimiter(LOGIN_LIMIT)
const registerLimiter = createRateLimiter(REGISTER_LIMIT)

// 客户端 IP：默认只信 socket 地址；部署在 Nginx 等反代后时设 TRUST_PROXY=1，
// 才采信 X-Forwarded-For / X-Real-IP，否则直连者可伪造头绕过限流
function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    if (xff) return xff
    if (req.headers['x-real-ip']) return String(req.headers['x-real-ip']).trim()
  }
  return String(req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '')
}

// 限流拒绝响应：429 + Retry-After，文案告知等待分钟数
function tooMany(res, retryAfterSec) {
  res.setHeader('Retry-After', String(retryAfterSec))
  return fail(res, 429, `尝试过于频繁，请 ${Math.ceil(retryAfterSec / 60)} 分钟后再试`)
}

const router = Router()

const ok = (res, data) => res.json({ code: 200, data })
const fail = (res, status, message) => res.status(status).json({ code: status, message })

function parseBearer(req) {
  // 用字符串前缀判定而非正则，规避不同运行时对转义的处理差异
  const h = String(req.headers.authorization || '').trim()
  const prefix = 'Bearer'
  if (h.length <= prefix.length || h.slice(0, prefix.length).toLowerCase() !== 'bearer') return ''
  return h.slice(prefix.length).trim()
}

// 可选鉴权：有有效 token 返回用户，否则返回 null 且不写响应。
// 供「签名或本人登录二选一」的端点使用（如云端音频读取）
export async function optionalUser(req) {
  const token = parseBearer(req)
  if (!token) return null
  const session = store.findSession(await sha256Hex(token))
  if (!session) return null
  return store.findUserById(session.userId) || null
}

// 统一鉴权：无 token / token 无效或过期 / 用户已不存在，都返回 401
// 导出供音频缓存等其它路由复用（内部已自行写出 401 响应）
export async function requireUser(req, res) {
  const user = await optionalUser(req)
  if (!user) { fail(res, 401, '未登录或登录已过期'); return null }
  return user
}

async function issueToken(user) {
  const token = randomHex()
  const now = Date.now()
  store.createSession({
    tokenHash: await sha256Hex(token),
    userId: user.id,
    expiresAt: now + SESSION_TTL_MS,
    createdAt: new Date(now).toISOString()
  })
  return token
}

router.post('/auth/register', async (req, res) => {
  const username = normalizeUsername(req.body?.username)
  const password = String(req.body?.password ?? '')
  const err = validateUsername(username) || validatePassword(password)
  if (err) return fail(res, 400, err)
  // 注册限流按 IP 计数（含成功注册），防批量注册刷云端音频配额
  const regKey = `register:${clientIp(req)}`
  const regCheck = registerLimiter.check(regKey)
  if (regCheck.limited) return tooMany(res, regCheck.retryAfterSec)
  registerLimiter.hit(regKey)
  if (store.findUsersByUsername(username).length) return fail(res, 409, '该用户名已被注册')
  const passwordHash = await hashPassword(password)
  const user = store.createUser({ id: store.newUserId(), username, passwordHash, createdAt: new Date().toISOString() })
  if (!user) return fail(res, 409, '该用户名已被注册')
  return ok(res, { token: await issueToken(user), user })
})

router.post('/auth/login', async (req, res) => {
  const username = normalizeUsername(req.body?.username)
  const password = String(req.body?.password ?? '')
  // 登录限流按 IP+用户名计失败次数，成功后清除；锁定期间连正确密码也拒绝
  const loginKey = `login:${clientIp(req)}:${username}`
  const loginCheck = loginLimiter.check(loginKey)
  if (loginCheck.limited) return tooMany(res, loginCheck.retryAfterSec)
  const candidates = store.findUsersByUsername(username)
  // 用户名不存在时也做一次等量 PBKDF2 运算，避免通过响应耗时枚举已注册用户名；
  // 存量同名多账号时逐个验密码，命中哪个进哪个
  const dummy = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${'0'.repeat(SALT_BYTES * 2)}$${'0'.repeat(KEY_BYTES * 2)}`
  let user = null
  if (!candidates.length) {
    await verifyPassword(password, dummy)
  } else {
    for (const cand of candidates) {
      if (await verifyPassword(password, cand.passwordHash)) { user = cand; break }
    }
  }
  if (!user) {
    loginLimiter.hit(loginKey)
    return fail(res, 401, '用户名或密码错误')
  }
  loginLimiter.reset(loginKey)
  return ok(res, { token: await issueToken(user), user: { id: user.id, username: user.username } })
})

router.get('/auth/me', async (req, res) => {
  const user = await requireUser(req, res)
  if (!user) return
  return ok(res, { user: { id: user.id, username: user.username } })
})

router.post('/auth/logout', async (req, res) => {
  const token = parseBearer(req)
  if (token) store.deleteSession(await sha256Hex(token))
  return ok(res, { ok: true })
})

router.get('/favorites', async (req, res) => {
  const user = await requireUser(req, res)
  if (!user) return
  return ok(res, { records: store.getFavorites(user.id) })
})

router.put('/favorites', async (req, res) => {
  if (!Array.isArray(req.body?.records)) return fail(res, 400, 'records 必须是数组')
  const user = await requireUser(req, res)
  if (!user) return
  const records = sanitizeRecords(req.body.records)
  const merged = store.mergeFavorites(user.id, records)
  // 取消收藏的歌曲同步删除云端音频副本，释放配额并防止循环收藏刷满磁盘（幂等）
  try {
    audioStore.removeByUserSongs(user.id, merged.filter(r => r.deleted).map(r => r.id))
  } catch { /* 清理失败不阻塞收藏同步，下次同步会重试 */ }
  return ok(res, { records: merged })
})

export default router

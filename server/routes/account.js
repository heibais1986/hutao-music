// Express 端账号与收藏接口。
// 路由契约与 worker/src/account.js 完全一致，前端一套代码可同时对接两个后端。
import { Router } from 'express'
import {
  hashPassword, verifyPassword, validateUsername, validatePassword,
  normalizeUsername, randomHex, sha256Hex, SESSION_TTL_MS,
  PBKDF2_ITERATIONS, SALT_BYTES, KEY_BYTES, sanitizeRecords
} from '../../shared/account-core.js'
import * as store from '../account-store.js'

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

// 统一鉴权：无 token / token 无效或过期 / 用户已不存在，都返回 401
// 导出供音频缓存等其它路由复用（内部已自行写出 401 响应）
export async function requireUser(req, res) {
  const token = parseBearer(req)
  if (!token) { fail(res, 401, '未登录或登录已过期'); return null }
  const session = store.findSession(await sha256Hex(token))
  if (!session) { fail(res, 401, '未登录或登录已过期'); return null }
  const user = store.findUserById(session.userId)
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
  if (store.findUserByUsername(username)) return fail(res, 409, '该用户名已被注册')
  const passwordHash = await hashPassword(password)
  const user = store.createUser({ id: store.newUserId(), username, passwordHash, createdAt: new Date().toISOString() })
  if (!user) return fail(res, 409, '该用户名已被注册')
  return ok(res, { token: await issueToken(user), user })
})

router.post('/auth/login', async (req, res) => {
  const username = normalizeUsername(req.body?.username)
  const password = String(req.body?.password ?? '')
  const user = store.findUserByUsername(username)
  // 用户名不存在时也做一次等量 PBKDF2 运算，避免通过响应耗时枚举已注册用户名
  const dummy = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${'0'.repeat(SALT_BYTES * 2)}$${'0'.repeat(KEY_BYTES * 2)}`
  const matched = await verifyPassword(password, user?.passwordHash || dummy)
  if (!user || !matched) return fail(res, 401, '用户名或密码错误')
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
  return ok(res, { records: store.mergeFavorites(user.id, records) })
})

export default router

// Node/Express 端账号与收藏存储：单文件 JSON + 原子替换写入。
// 数据文件由 docker-compose 的 ./server/data 卷挂载，容器重建不会丢账号。
// 读写都是同步操作，Node 单进程内不存在并发覆盖问题。
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { randomHex, mergeRecords, sanitizeRecords } from '../shared/account-core.js'

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'data')
const DATA_FILE = resolve(DATA_DIR, 'accounts.json')

function empty() {
  return { users: [], sessions: [], favorites: {} }
}

function read() {
  try {
    if (!existsSync(DATA_FILE)) return empty()
    let text = readFileSync(DATA_FILE, 'utf8')
    // 去掉可能存在的 UTF-8 BOM（按码点判定，不依赖正则转义）
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
    const raw = JSON.parse(text)
    return {
      users: Array.isArray(raw.users) ? raw.users : [],
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      favorites: raw.favorites && typeof raw.favorites === 'object' ? raw.favorites : {}
    }
  } catch {
    // 文件损坏时返回空结构而不是崩溃；后续写入会重建文件
    return empty()
  }
}

function write(data) {
  mkdirSync(DATA_DIR, { recursive: true })
  const tmp = `${DATA_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(data), 'utf8')
  renameSync(tmp, DATA_FILE)
}

export function newUserId() {
  return randomHex(16)
}

// 按规范化（小写）用户名查询全部匹配账号：新账号存的已是小写，
// 存量混合大小写账号靠不敏感比较兼容；存量同名多账号时返回多个，
// 登录时逐个验密码、命中哪个进哪个（与 Worker 版行为一致）
export function findUsersByUsername(username) {
  const target = String(username || '').toLowerCase()
  return read().users.filter(u => String(u.username || '').toLowerCase() === target)
}

export function findUserById(id) {
  return read().users.find(u => u.id === id) || null
}

export function createUser({ id, username, passwordHash, createdAt }) {
  const data = read()
  // 查重同样大小写不敏感，防止注册出 Alice/alice 两个账号
  if (data.users.some(u => String(u.username || '').toLowerCase() === String(username).toLowerCase())) return null
  data.users.push({ id, username, passwordHash, createdAt })
  write(data)
  return { id, username }
}

export function createSession({ tokenHash, userId, expiresAt, createdAt }) {
  const data = read()
  data.sessions = data.sessions.filter(s => Number(s.expiresAt) > Date.now())
  data.sessions.push({ tokenHash, userId, expiresAt, createdAt })
  write(data)
}

export function findSession(tokenHash) {
  const data = read()
  const session = data.sessions.find(s => s.tokenHash === tokenHash)
  if (!session) return null
  if (Number(session.expiresAt) <= Date.now()) {
    data.sessions = data.sessions.filter(s => s.tokenHash !== tokenHash)
    write(data)
    return null
  }
  return session
}

export function deleteSession(tokenHash) {
  const data = read()
  const next = data.sessions.filter(s => s.tokenHash !== tokenHash)
  if (next.length !== data.sessions.length) {
    data.sessions = next
    write(data)
  }
}

export function getFavorites(userId) {
  const data = read()
  return sanitizeRecords(data.favorites[userId] || [])
}

// 服务端也做一次 LWW 合并再落盘：多设备同时上传时保留各自最新变更
export function mergeFavorites(userId, incoming) {
  const data = read()
  const merged = mergeRecords(sanitizeRecords(data.favorites[userId] || []), incoming)
  data.favorites[userId] = merged
  write(data)
  return merged
}

// 账号与收藏同步的同构核心：Cloudflare Workers / Node 20+ / 浏览器三端共用。
// 只依赖 Web Crypto（globalThis.crypto）与纯函数，保证三端的密码哈希、输入校验
// 和收藏合并规则完全一致，避免「在一个端注册、另一个端登不上」或合并结果分歧。
// 注意：模块顶层不得调用 crypto.subtle，保证非安全上下文的 WebView 也能安全导入。

const enc = new TextEncoder()

// Cloudflare Workers 免费版每次请求 CPU 上限 10ms，超出返回 Error 1102（客户端看到 500）。
// 实测 WebCrypto PBKDF2-SHA256 单次耗时：120000 次约 97ms、20000 次约 16ms、5000 次约 5ms。
// 取 5000 次作为 Worker 与 Node 共用的统一值，为路由解析与 D1 操作留出余量。
// 迭代次数随哈希一起存储（pbkdf2-sha256$<迭代>$<盐>$<派生值>），
// 将来升级 Workers 付费版后可平滑调高，老账号按自身记录的迭代次数验证，不受影响。
export const PBKDF2_ITERATIONS = 5000
export const SALT_BYTES = 16
export const KEY_BYTES = 32
export const TOKEN_BYTES = 32
export const USERNAME_MIN = 3
export const USERNAME_MAX = 20
export const PASSWORD_MIN = 6
export const PASSWORD_MAX = 64
export const MAX_FAVORITES = 999
export const MAX_SONG_JSON = 8192
export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000

function bytesToHex(bytes) {
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

// 常数时间比较，避免通过响应耗时逐字节推断哈希值
function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export function randomHex(byteLen = TOKEN_BYTES) {
  const bytes = new Uint8Array(byteLen)
  globalThis.crypto.getRandomValues(bytes)
  return bytesToHex(bytes)
}

export async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', enc.encode(text))
  return bytesToHex(new Uint8Array(digest))
}

async function derivePassword(password, saltHex, iterations) {
  const key = await globalThis.crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations },
    key,
    KEY_BYTES * 8
  )
  return bytesToHex(new Uint8Array(bits))
}

// 密码存储格式：pbkdf2-sha256$<迭代次数>$<盐 hex>$<派生值 hex>
// 只存派生值与盐，绝不存明文密码；迭代次数写入值中，便于日后平滑升级算法。
export async function hashPassword(password) {
  const salt = randomHex(SALT_BYTES)
  const hash = await derivePassword(password, salt, PBKDF2_ITERATIONS)
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${salt}$${hash}`
}

export async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$')
    if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false
    const iterations = Number(parts[1])
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1000000) return false
    if (!/^[0-9a-f]+$/.test(parts[2]) || !/^[0-9a-f]+$/.test(parts[3])) return false
    if (parts[2].length !== SALT_BYTES * 2 || parts[3].length !== KEY_BYTES * 2) return false
    const actual = await derivePassword(String(password), parts[2], iterations)
    return constantTimeEqual(actual, parts[3])
  } catch {
    return false
  }
}

// 用户名大小写不敏感：规范化时统一转小写再存储/查询，
// 注册 Alice 后用 alice / ALICE 都能登录，且不能再注册出同名不同大小写的账号。
// 存量混合大小写账号靠两端查询时的不敏感匹配兼容（见 worker/server 的 findUsersByName），
// 无需迁移数据；若存量已有 Alice 与 alice 两个账号，登录时按密码匹配到对应那个。
export function normalizeUsername(name) {
  return String(name ?? '').trim().toLowerCase()
}

export function validateUsername(name) {
  const n = normalizeUsername(name)
  if (n.length < USERNAME_MIN || n.length > USERNAME_MAX) return `用户名需 ${USERNAME_MIN}–${USERNAME_MAX} 个字符`
  // 显式码点白名单：数字、大小写字母、下划线、CJK 统一表意文字（U+4E00–U+9FA5）。
  // 用码点判定而非正则转义，避免不同打包器对 Unicode 转义的处理差异。
  for (const ch of n) {
    const code = ch.codePointAt(0)
    const allowed = (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || code === 95
      || (code >= 0x4e00 && code <= 0x9fa5)
    if (!allowed) return '用户名只能包含中文、字母、数字和下划线'
  }
  return null
}

export function validatePassword(password) {
  const p = String(password ?? '')
  if (p.length < PASSWORD_MIN || p.length > PASSWORD_MAX) return `密码需 ${PASSWORD_MIN}–${PASSWORD_MAX} 个字符`
  return null
}

// 收藏记录规范化为 { id, song|null, ts, deleted }：
// 只保留必要字段、限制单条歌曲元数据长度，防止畸形或超大 payload 入库。
export function sanitizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = raw.id == null ? '' : String(raw.id)
  if (!id || id.length > 200) return null
  const ts = Number(raw.ts)
  if (!Number.isFinite(ts) || ts <= 0) return null
  const deleted = raw.deleted === true
  let song = null
  if (!deleted) {
    if (!raw.song || typeof raw.song !== 'object') return null
    try {
      const json = JSON.stringify(raw.song)
      if (!json || json.length > MAX_SONG_JSON) return null
      song = JSON.parse(json)
    } catch { return null }
  }
  return { id, song, ts: Math.floor(ts), deleted }
}

export function sanitizeRecords(list) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const r = sanitizeRecord(raw)
    if (!r || seen.has(r.id)) continue
    seen.add(r.id)
    out.push(r)
  }
  return out
}

// LWW（后写获胜）合并：同一 id 取 ts 较大的记录，ts 相同以 b 为准。
// 删除以墓碑 deleted:true 参与合并，因此换设备时已取消收藏的歌曲不会复活，
// 多设备并发上传也不会互相覆盖成旧状态。
// 例外：云端音频副本标记 song.cloudAudio 不跟随覆盖，落选记录有而胜出记录没有时继承过来，
// 否则同 ts 合并会被远端旧记录冲掉（原因见 inheritCloudAudio）。
export function mergeRecords(a, b) {
  const map = new Map()
  for (const r of sanitizeRecords(a)) map.set(r.id, r)
  for (const r of sanitizeRecords(b)) {
    const prev = map.get(r.id)
    if (!prev || r.ts >= prev.ts) map.set(r.id, inheritCloudAudio(prev, r))
  }
  return [...map.values()].sort((x, y) => y.ts - x.ts).slice(0, MAX_FAVORITES)
}

// 把落选记录 prev 上的云端音频副本标记继承到胜出记录 next（next 自己已有则保持不变）。
// 背景：固化成功后前端只回写 song.cloudAudio、故意不改 ts（避免打乱 LWW 排序），按原合并规则，
// 下一次同步「同 ts 以远端为准」会让不带标记的远端旧记录原样覆盖回来——结果是本地标记每次
// 同步都丢（重启后「云端」徽标消失、播放不走副本），标记也永远上传不到云端、带不到别的设备。
// 副本按「账号 + 歌曲 + 音质」存在，标记只取决于歌曲本身，继承不会串数据；墓碑（song 为 null）不继承。
function inheritCloudAudio(prev, next) {
  const from = prev && prev.song ? prev.song.cloudAudio : null
  if (!next.song || !from || !from.key) return next
  if (next.song.cloudAudio && next.song.cloudAudio.key) return next
  return { ...next, song: { ...next.song, cloudAudio: from } }
}

// 从记录中取出界面要渲染的歌曲列表（过滤墓碑，按加入时间倒序）
export function visibleSongs(records) {
  return sanitizeRecords(records)
    .filter(r => !r.deleted && r.song)
    .sort((a, b) => b.ts - a.ts)
    .map(r => r.song)
}

// 云端音频副本的短时签名链接：Node 与 Worker 共用同一套签名规则。
//
// 为什么要签名：副本读取接口以前只凭 128 位随机 key 放行，链接一旦泄漏
// （访问日志、浏览器历史、转发）就永久可下载且不可撤销。现在读取必须带
// HMAC-SHA256 签名与过期时间，签名由登录态接口现签现发、只活 2 小时；
// 收藏记录里只保存 key，不保存带签名的地址。
//
// 密钥来自环境变量 AUDIO_SIGNING_SECRET（Worker 用 wrangler secret，
// Node 用环境变量），两端部署同一服务时必须一致。未配置时签名与验签
// 一律失败（fail closed）：宁可副本暂时播不了，也不能退回无鉴权直链。
// 更换密钥会让已签发的链接立即失效，播放端会自动重新签名，无需迁移数据。

// 签名链接有效期（秒）：覆盖一次播放 + 拖动进度 + 断线重连，过期后前端重新签名
export const AUDIO_URL_TTL_SEC = 2 * 60 * 60
// 每用户云端副本总量配额默认值（2 GiB）：单曲上限 50 MB 时约可固化 40 首无损，
// 足够个人收藏；可用环境变量 AUDIO_QUOTA_BYTES 调整（字节数，0 表示不限制）
export const AUDIO_QUOTA_DEFAULT_BYTES = 2 * 1024 * 1024 * 1024

// 解析配额环境变量。参数：raw - 原始字符串；返回字节数（0 = 不限制）
export function parseAudioQuota(raw) {
  if (raw === undefined || raw === null || raw === '') return AUDIO_QUOTA_DEFAULT_BYTES
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : AUDIO_QUOTA_DEFAULT_BYTES
}

const encoder = new TextEncoder()

// 把字节数组转 hex 小写。参数：buf - ArrayBuffer 或 Uint8Array
function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// 用密钥对「key + 过期时间」做 HMAC-SHA256。参数：secret/key/exp；返回 hex 签名
async function hmacHex(secret, key, exp) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('当前环境不支持 Web Crypto，无法签名音频链接')
  const cryptoKey = await subtle.importKey(
    'raw', encoder.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  )
  const sig = await subtle.sign('HMAC', cryptoKey, encoder.encode(`${key}.${exp}`))
  return toHex(sig)
}

// 常数时间比较，避免通过响应耗时逐字符猜出签名。参数：a/b - 待比较字符串
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * 为副本 key 签发短时链接。参数：secret - 签名密钥；key - 副本 key；
 * ttlSec - 有效期秒数（默认 AUDIO_URL_TTL_SEC）。
 * 返回 { url, expiresAt }；密钥未配置时抛错，调用方应回 500 并提示配置。
 */
export async function signAudioUrl(secret, key, ttlSec = AUDIO_URL_TTL_SEC) {
  if (!secret) throw new Error('AUDIO_SIGNING_SECRET 未配置，云端音频签名不可用')
  const exp = Math.floor(Date.now() / 1000) + ttlSec
  const sig = await hmacHex(secret, key, exp)
  return { url: `/api/audio/${key}?exp=${exp}&sig=${sig}`, expiresAt: exp * 1000 }
}

/**
 * 校验签名链接。参数：secret - 签名密钥；key - 副本 key；
 * exp/sig - 查询参数。返回 boolean；过期、篡改、密钥未配置均为 false。
 */
export async function verifyAudioSignature(secret, key, exp, sig) {
  if (!secret || !key || !sig) return false
  const expNum = Number(exp)
  if (!Number.isFinite(expNum) || expNum <= Math.floor(Date.now() / 1000)) return false
  try {
    return timingSafeEqual(await hmacHex(secret, key, expNum), String(sig))
  } catch {
    return false
  }
}

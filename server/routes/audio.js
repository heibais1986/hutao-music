// Express 端「收藏歌曲云端音频副本」接口。
// 路由契约、校验规则与 worker/src/audio.js 完全一致，前端一套代码对接两个后端。
import { Router } from 'express'
import { randomHex } from '../../shared/account-core.js'
import {
  sanitizeCacheRequest, fetchAudioSource, resolveAudioType,
  MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, buildAudioFileName,
  parseRangeHeader, contentRangeValue
} from '../../shared/audio-core.js'
import { requireUser, optionalUser } from './account.js'
// 短时签名链接与配额规则（与 Worker 版共用，见 shared/audio-signing.js）
import { signAudioUrl, verifyAudioSignature, parseAudioQuota } from '../../shared/audio-signing.js'
import * as store from '../audio-store.js'

const router = Router()

const ok = (res, data) => res.json({ code: 200, data })
const fail = (res, status, message) => res.status(status).json({ code: status, message })

// 签名链接只活 2 小时，缓存也只允许私有短缓存，不能再 public immutable 一年
const CACHE_CONTROL = 'private, max-age=3600'
const SIGNING_SECRET = () => process.env.AUDIO_SIGNING_SECRET || ''
const SOURCE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'audio/*, application/octet-stream, */*'
}

const validKey = (k) => typeof k === 'string' && k.length === 32 && /^[0-9a-f]+$/.test(k)

// 对外元数据：url 为现签的短时链接；前端收藏记录里只保存 key，
// 播放前再调 /api/audio/sign 换新链接（见 src/services/audioCache.js）
async function publicMeta(m) {
  const signed = await signAudioUrl(SIGNING_SECRET(), m.audioKey)
  return {
    key: m.audioKey, url: signed.url, urlExpiresAt: signed.expiresAt, size: Number(m.size),
    contentType: m.contentType, fileName: m.fileName, quality: m.quality,
    title: m.title, artist: m.artist, cachedAt: m.createdAt
  }
}

function disposition(fileName) {
  const name = String(fileName)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : '.mp3'
  return `attachment; filename="hutao-audio${ext}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function selfOriginOf(req) {
  return `${req.protocol}://${req.get('host')}`
}

router.post('/audio/cache', async (req, res) => {
  const user = await requireUser(req, res)
  if (!user) return
  const input = sanitizeCacheRequest(req.body)
  if (input.error) return fail(res, 400, input.error)

  const existing = store.findByUserSong(user.id, input.songId, input.quality)
  if (existing && store.hasAudio(existing.audioKey)) {
    return ok(res, { ...await publicMeta(existing), reused: true })
  }
  if (existing) store.removeByKey(existing.audioKey)

  // 配额预检：已用满时直接拒绝，避免白白下载一遍源音频；
  // 下载后还会按实际字节数再检一次（见下方），两道一起堵住刷存储
  const quota = parseAudioQuota(process.env.AUDIO_QUOTA_BYTES)
  const usedBytes = store.statusFor(user.id).bytes
  if (quota > 0 && usedBytes >= quota) {
    return fail(res, 413, '云端音频配额已满，请取消收藏部分歌曲后重试')
  }

  let upstream
  try {
    upstream = await fetchAudioSource(input.sourceUrl, {
      headers: SOURCE_HEADERS,
      selfOrigin: selfOriginOf(req)
    })
  } catch (e) {
    return fail(res, 502, `源音频抓取失败：${e.message || '网络异常'}`)
  }

  const declared = Number(upstream.headers.get('content-length') || 0)
  if (declared > MAX_AUDIO_BYTES) return fail(res, 413, '音频超过 50 MB 上限')

  let bytes
  try { bytes = new Uint8Array(await upstream.arrayBuffer()) } catch (e) {
    return fail(res, 502, `源音频读取失败：${e.message || '网络异常'}`)
  }
  if (bytes.length > MAX_AUDIO_BYTES) return fail(res, 413, '音频超过 50 MB 上限')
  if (bytes.length < MIN_AUDIO_BYTES) return fail(res, 400, '音频内容过小，疑似错误页')
  if (quota > 0 && usedBytes + bytes.length > quota) {
    return fail(res, 413, '云端音频配额不足，请取消收藏部分歌曲后重试')
  }

  // 以文件头魔数为准判定音频：部分 CDN 会把真音频标成别的 Content-Type，
  // 只看响应头会误判成错误页。与 worker/src/audio.js 保持同一套规则
  const audio = resolveAudioType(bytes, upstream.headers.get('content-type') || 'audio/mpeg')
  if (audio.error) return fail(res, 400, audio.error)
  const contentType = audio.contentType

  const audioKey = randomHex(16)
  const fileName = buildAudioFileName(input.title || input.songId, input.artist, contentType)
  const meta = {
    audioKey, userId: user.id, songId: input.songId, platform: input.platform,
    quality: input.quality, title: input.title, artist: input.artist,
    fileName, contentType, size: bytes.length, createdAt: new Date().toISOString()
  }
  try {
    store.writeAudio(audioKey, bytes)
  } catch (e) {
    return fail(res, 500, `音频写入失败：${e.message || '磁盘异常'}`)
  }
  const saved = store.upsert(meta)
  // 并发下另一请求先落库：删掉本次多余文件，统一返回已有副本
  if (saved.audioKey !== audioKey) {
    try { store.removeByKey(audioKey) } catch { /* 清理失败不影响结果 */ }
  }
  return ok(res, { ...await publicMeta(saved), reused: saved.audioKey !== audioKey })
})

// 登录态统计：供「我的」页展示已固化数量与占用空间
router.get('/audio/status', async (req, res) => {
  const user = await requireUser(req, res)
  if (!user) return
  return ok(res, {
    ...store.statusFor(user.id),
    quotaBytes: parseAudioQuota(process.env.AUDIO_QUOTA_BYTES)
  })
})

// 为已有副本现签短时链接：播放/下载前调用。必须登录且副本属于本人，
// 这样收藏记录里保存的 key 本身不再是可直接下载的凭据
router.post('/audio/sign', async (req, res) => {
  const user = await requireUser(req, res)
  if (!user) return
  const key = String(req.body?.key || '')
  if (!validKey(key)) return fail(res, 400, 'key 格式不正确')
  const meta = store.findByKey(key)
  if (!meta || meta.userId !== user.id) return fail(res, 404, '副本不存在或不属于当前账号')
  try {
    const signed = await signAudioUrl(SIGNING_SECRET(), key)
    return ok(res, { key, url: signed.url, urlExpiresAt: signed.expiresAt })
  } catch (e) {
    return fail(res, 500, e.message)
  }
})

// 音频读取：Range（拖动进度条）、HEAD、?download=1 强制下载。
// 注册在 /audio/status 之后，避免 status 被 :key 捕获。
async function serveAudio(req, res, isHead) {
  const key = req.params.key
  if (!validKey(key)) return res.status(404).send('not found')
  const meta = store.findByKey(key)
  if (!meta || !store.hasAudio(key)) return res.status(404).send('not found')
  // 放行条件二选一：有效的短时签名（<audio>/下载走这条），
  // 或本人登录态（fetch 类请求可带 Authorization 头）
  const signedOk = await verifyAudioSignature(SIGNING_SECRET(), key, req.query.exp, req.query.sig)
  if (!signedOk) {
    const user = await optionalUser(req)
    if (!user || user.id !== meta.userId) return res.status(403).send('forbidden')
  }

  const size = store.audioSize(key)
  const parsed = parseRangeHeader(req.headers.range, size)
  if (parsed === 'invalid') {
    res.setHeader('Content-Range', `bytes */${size}`)
    return res.status(416).end()
  }
  const headers = {
    'Content-Type': meta.contentType || 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Cache-Control': CACHE_CONTROL,
    'Access-Control-Allow-Origin': '*',
    'Content-Length': String(parsed ? parsed.length : size)
  }
  if (parsed) headers['Content-Range'] = contentRangeValue(parsed.start, parsed.end, size)
  if (req.query.download === '1') headers['Content-Disposition'] = disposition(meta.fileName)
  res.writeHead(parsed ? 206 : 200, headers)
  if (isHead) return res.end()
  const stream = parsed
    ? store.openAudioRange(key, parsed.start, parsed.end)
    : store.openAudioRange(key, 0, size - 1)
  stream.on('error', () => { try { res.destroy() } catch { /* 客户端已断开 */ } })
  stream.pipe(res)
}

router.get('/audio/:key', (req, res) => serveAudio(req, res, false))
router.head('/audio/:key', (req, res) => serveAudio(req, res, true))

export default router

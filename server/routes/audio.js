// Express 端「收藏歌曲云端音频副本」接口。
// 路由契约、校验规则与 worker/src/audio.js 完全一致，前端一套代码对接两个后端。
import { Router } from 'express'
import { randomHex } from '../../shared/account-core.js'
import {
  sanitizeCacheRequest, fetchAudioSource, looksLikeAudio, isRejectedContentType,
  MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, buildAudioFileName,
  parseRangeHeader, contentRangeValue
} from '../../shared/audio-core.js'
import { requireUser } from './account.js'
import * as store from '../audio-store.js'

const router = Router()

const ok = (res, data) => res.json({ code: 200, data })
const fail = (res, status, message) => res.status(status).json({ code: status, message })

const CACHE_CONTROL = 'public, max-age=31536000, immutable'
const SOURCE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'audio/*, application/octet-stream, */*'
}

const validKey = (k) => typeof k === 'string' && k.length === 32 && /^[0-9a-f]+$/.test(k)

function publicMeta(m) {
  return {
    key: m.audioKey, url: `/api/audio/${m.audioKey}`, size: Number(m.size),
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
    return ok(res, { ...publicMeta(existing), reused: true })
  }
  if (existing) store.removeByKey(existing.audioKey)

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

  const contentType = String(upstream.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim()
  if (isRejectedContentType(contentType)) return fail(res, 400, `源地址返回的不是音频（${contentType}）`)
  if (!looksLikeAudio(bytes, contentType)) return fail(res, 400, '源地址返回的内容不是有效音频')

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
  return ok(res, { ...publicMeta(saved), reused: saved.audioKey !== audioKey })
})

// 登录态统计：供「我的」页展示已固化数量与占用空间
router.get('/audio/status', async (req, res) => {
  const user = await requireUser(req, res)
  if (!user) return
  return ok(res, store.statusFor(user.id))
})

// 音频读取：Range（拖动进度条）、HEAD、?download=1 强制下载。
// 注册在 /audio/status 之后，避免 status 被 :key 捕获。
async function serveAudio(req, res, isHead) {
  const key = req.params.key
  if (!validKey(key)) return res.status(404).send('not found')
  const meta = store.findByKey(key)
  if (!meta || !store.hasAudio(key)) return res.status(404).send('not found')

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

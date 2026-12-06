// Cloudflare Workers 端「收藏歌曲云端音频副本」：D1 元数据 + R2 对象存储。
// 与 server/routes/audio.js 使用完全相同的接口契约和 shared/audio-core.js 校验规则。
//
// 流程：用户点收藏 → 前端提交当时的有效直链 → 服务端代理下载并校验为真实音频
// → 写入 R2（audio/<随机 key>）并在 D1 登记 → 返回 /api/audio/<key>。
// 之后播放、拖动进度、下载都直接读这份副本，源链接失效也不受影响。
//
// 读取接口不要求登录：audio_key 是服务端生成的 128 位随机值且必须在 D1 有登记，
// 属于「能力 URL」（知道 key 才能取），这样 <audio> 与浏览器下载无需附加 Authorization
// 头即可工作。代价是 URL 会出现在访问日志中，等同于一条不公开列举的分享链接。
import { randomHex } from '../../shared/account-core.js'
import {
  sanitizeCacheRequest, fetchAudioSource, resolveAudioType,
  MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, buildAudioFileName,
  parseRangeHeader, contentRangeValue
} from '../../shared/audio-core.js'
import { requireUser } from './account.js'

const ok = (c, data) => c.json({ code: 200, data })
const fail = (c, status, message) => c.json({ code: status, message }, status)

const AUDIO_KEY_PREFIX = 'audio/'
const CACHE_CONTROL = 'public, max-age=31536000, immutable'
const SOURCE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'audio/*, application/octet-stream, */*'
}

const validKey = (k) => typeof k === 'string' && k.length === 32 && /^[0-9a-f]+$/.test(k)

function publicMeta(row) {
  return {
    key: row.audio_key,
    url: `/api/audio/${row.audio_key}`,
    size: Number(row.size),
    contentType: row.content_type,
    fileName: row.file_name,
    quality: row.quality,
    title: row.title,
    artist: row.artist,
    cachedAt: row.created_at
  }
}

function selfOriginOf(c) {
  try { return new URL(c.req.url).origin } catch { return '' }
}

async function findExisting(db, userId, songId, quality) {
  return await db.prepare(
    'SELECT * FROM audio_files WHERE user_id = ?1 AND song_id = ?2 AND quality = ?3'
  ).bind(userId, songId, quality).first() || null
}

function disposition(fileName) {
  // 现代浏览器优先 filename*（UTF-8 中文名）；不支持的旧浏览器退到可读的 ASCII 名
  const name = String(fileName)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : '.mp3'
  return `attachment; filename="hutao-audio${ext}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

export function registerAudioRoutes(app) {
  // 幂等缓存：同一账号同一首歌同一音质只存一份；已存在时直接返回旧副本，不重复下载。
  app.post('/api/audio/cache', async (c) => {
    const user = await requireUser(c)
    if (!user) return fail(c, 401, '未登录或登录已过期')
    if (!c.env.DB || !c.env.DOWNLOADS) return fail(c, 500, '音频存储未配置')

    let body
    try { body = await c.req.json() } catch { return fail(c, 400, '请求格式错误') }
    const req = sanitizeCacheRequest(body)
    if (req.error) return fail(c, 400, req.error)

    const existing = await findExisting(c.env.DB, user.id, req.songId, req.quality)
    if (existing) {
      // R2 对象可能被人工清理，元数据还在但实体没了 → 删掉记录重新抓取
      const head = await c.env.DOWNLOADS.head(existing.r2_key)
      if (head) return ok(c, { ...publicMeta(existing), reused: true })
      await c.env.DB.prepare('DELETE FROM audio_files WHERE audio_key = ?1').bind(existing.audio_key).run()
    }

    let upstream
    try {
      upstream = await fetchAudioSource(req.sourceUrl, {
        headers: SOURCE_HEADERS,
        selfOrigin: selfOriginOf(c)
      })
    } catch (e) {
      return fail(c, 502, `源音频抓取失败：${e.message || '网络异常'}`)
    }

    const declared = Number(upstream.headers.get('content-length') || 0)
    if (declared > MAX_AUDIO_BYTES) return fail(c, 413, '音频超过 50 MB 上限')

    let bytes
    try { bytes = new Uint8Array(await upstream.arrayBuffer()) } catch (e) {
      return fail(c, 502, `源音频读取失败：${e.message || '网络异常'}`)
    }
    if (bytes.length > MAX_AUDIO_BYTES) return fail(c, 413, '音频超过 50 MB 上限')
    if (bytes.length < MIN_AUDIO_BYTES) return fail(c, 400, '音频内容过小，疑似错误页')

    // 以文件头魔数为准判定音频：QQ 音乐等 CDN 对海外节点会把真音频标成
    // application/x-www-form-urlencoded，只看响应头会误判成错误页（见 resolveAudioType）
    const audio = resolveAudioType(bytes, upstream.headers.get('content-type') || 'audio/mpeg')
    if (audio.error) return fail(c, 400, audio.error)
    const contentType = audio.contentType

    const audioKey = randomHex(16)
    const r2Key = AUDIO_KEY_PREFIX + audioKey
    const fileName = buildAudioFileName(req.title || req.songId, req.artist, contentType)
    const createdAt = new Date().toISOString()
    try {
      await c.env.DOWNLOADS.put(r2Key, bytes, {
        httpMetadata: { contentType },
        customMetadata: { songId: req.songId, quality: req.quality }
      })
    } catch (e) {
      return fail(c, 500, `音频写入失败：${e.message || '存储异常'}`)
    }
    try {
      // OR REPLACE：并发缓存同一首歌时以最后一次为准，避免唯一索引报错
      await c.env.DB.prepare(
        `INSERT OR REPLACE INTO audio_files
         (audio_key, user_id, song_id, platform, quality, title, artist, file_name, content_type, r2_key, size, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`
      ).bind(audioKey, user.id, req.songId, req.platform, req.quality, req.title, req.artist,
        fileName, contentType, r2Key, bytes.length, createdAt).run()
    } catch (e) {
      return fail(c, 500, `音频登记失败：${e.message || '数据库异常'}`)
    }
    return ok(c, {
      key: audioKey, url: `/api/audio/${audioKey}`, size: bytes.length,
      contentType, fileName, quality: req.quality, title: req.title,
      artist: req.artist, cachedAt: createdAt, reused: false
    })
  })

  // 登录态统计：供「我的」页展示已固化数量与占用空间
  app.get('/api/audio/status', async (c) => {
    const user = await requireUser(c)
    if (!user) return fail(c, 401, '未登录或登录已过期')
    const row = await c.env.DB.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(SUM(size), 0) AS bytes FROM audio_files WHERE user_id = ?1'
    ).bind(user.id).first()
    return ok(c, { count: Number(row?.cnt || 0), bytes: Number(row?.bytes || 0) })
  })

  // 音频读取：支持 Range（拖动进度条）、HEAD、?download=1 强制下载。
  // 注册在 /api/audio/status 之后，避免 status 被 :key 捕获。
  app.on(['GET', 'HEAD'], '/api/audio/:key', async (c) => {
    const key = c.req.param('key')
    if (!validKey(key)) return c.text('not found', 404)
    if (!c.env.DB || !c.env.DOWNLOADS) return c.text('storage not configured', 404)
    const row = await c.env.DB.prepare('SELECT * FROM audio_files WHERE audio_key = ?1').bind(key).first()
    if (!row) return c.text('not found', 404)

    const size = Number(row.size)
    const parsed = parseRangeHeader(c.req.header('range'), size)
    if (parsed === 'invalid') {
      return new Response('range not satisfiable', {
        status: 416, headers: { 'Content-Range': `bytes */${size}` }
      })
    }
    const options = parsed ? { range: { offset: parsed.start, length: parsed.length } } : undefined
    const obj = await c.env.DOWNLOADS.get(row.r2_key, options)
    if (!obj) return c.text('audio missing', 404)

    const headers = new Headers({
      'Content-Type': row.content_type || 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': CACHE_CONTROL,
      'Access-Control-Allow-Origin': '*'
    })
    const isRange = !!parsed
    headers.set('Content-Length', String(isRange ? parsed.length : size))
    if (isRange) {
      headers.set('Content-Range', contentRangeValue(parsed.start, parsed.end, size))
    }
    if (c.req.query('download') === '1') {
      headers.set('Content-Disposition', disposition(row.file_name))
    }
    const body = c.req.method === 'HEAD' ? null : obj.body
    return new Response(body, { status: isRange ? 206 : 200, headers })
  })
}

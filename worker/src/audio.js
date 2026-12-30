// Cloudflare Workers 端「收藏歌曲云端音频副本」：D1 元数据 + R2 对象存储。
// 与 server/routes/audio.js 使用完全相同的接口契约和 shared/audio-core.js 校验规则。
//
// 流程：用户点收藏 → 前端提交当时的有效直链 → 服务端代理下载并校验为真实音频
// → 写入 R2（audio/<随机 key>）并在 D1 登记 → 返回 /api/audio/<key>。
// 之后播放、拖动进度、下载都直接读这份副本，源链接失效也不受影响。
//
// 读取接口必须带短时签名（见 shared/audio-signing.js）：<audio> 与浏览器下载
// 无法附加 Authorization 头，所以由登录态接口现签 2 小时有效的链接，
// 泄漏的链接过期即失效。另设每用户总量配额，取消收藏时同步删除副本。
import { randomHex } from '../../shared/account-core.js'
import {
  sanitizeCacheRequest, fetchAudioSource, resolveAudioType,
  MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, buildAudioFileName,
  parseRangeHeader, contentRangeValue
} from '../../shared/audio-core.js'
import { requireUser } from './account.js'
// 短时签名链接与配额规则（与 Node 版共用）
import { signAudioUrl, verifyAudioSignature, parseAudioQuota } from '../../shared/audio-signing.js'

const ok = (c, data) => c.json({ code: 200, data })
const fail = (c, status, message) => c.json({ code: status, message }, status)

const AUDIO_KEY_PREFIX = 'audio/'
// 签名链接只活 2 小时，缓存也只允许私有短缓存，不能再 public immutable 一年
const CACHE_CONTROL = 'private, max-age=3600'
const SOURCE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'audio/*, application/octet-stream, */*'
}

const validKey = (k) => typeof k === 'string' && k.length === 32 && /^[0-9a-f]+$/.test(k)

// 对外元数据：url 为现签的短时链接；前端收藏记录里只保存 key，
// 播放前再调 /api/audio/sign 换新链接（见 src/services/audioCache.js）
async function publicMeta(env, row) {
  const signed = await signAudioUrl(env.AUDIO_SIGNING_SECRET, row.audio_key)
  return {
    key: row.audio_key,
    url: signed.url,
    urlExpiresAt: signed.expiresAt,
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
      if (head) return ok(c, { ...await publicMeta(c.env, existing), reused: true })
      await c.env.DB.prepare('DELETE FROM audio_files WHERE audio_key = ?1').bind(existing.audio_key).run()
    }

    // 配额预检：已用满时直接拒绝，避免白白下载一遍源音频；
    // 下载后还会按实际字节数再检一次（见下方），两道一起堵住刷存储
    const quota = parseAudioQuota(c.env.AUDIO_QUOTA_BYTES)
    const usedRow = await c.env.DB.prepare(
      'SELECT COALESCE(SUM(size), 0) AS bytes FROM audio_files WHERE user_id = ?1'
    ).bind(user.id).first()
    const usedBytes = Number(usedRow?.bytes || 0)
    if (quota > 0 && usedBytes >= quota) {
      return fail(c, 413, '云端音频配额已满，请取消收藏部分歌曲后重试')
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
    if (quota > 0 && usedBytes + bytes.length > quota) {
      return fail(c, 413, '云端音频配额不足，请取消收藏部分歌曲后重试')
    }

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
    const signed = await signAudioUrl(c.env.AUDIO_SIGNING_SECRET, audioKey)
    return ok(c, {
      key: audioKey, url: signed.url, urlExpiresAt: signed.expiresAt, size: bytes.length,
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
    return ok(c, {
      count: Number(row?.cnt || 0),
      bytes: Number(row?.bytes || 0),
      quotaBytes: parseAudioQuota(c.env.AUDIO_QUOTA_BYTES)
    })
  })

  // 为已有副本现签短时链接：播放/下载前调用。必须登录且副本属于本人，
  // 这样收藏记录里保存的 key 本身不再是可直接下载的凭据
  app.post('/api/audio/sign', async (c) => {
    const user = await requireUser(c)
    if (!user) return fail(c, 401, '未登录或登录已过期')
    if (!c.env.DB) return fail(c, 500, '音频存储未配置')
    let body
    try { body = await c.req.json() } catch { return fail(c, 400, '请求格式错误') }
    const key = String(body?.key || '')
    if (!validKey(key)) return fail(c, 400, 'key 格式不正确')
    const row = await c.env.DB.prepare(
      'SELECT audio_key FROM audio_files WHERE audio_key = ?1 AND user_id = ?2'
    ).bind(key, user.id).first()
    if (!row) return fail(c, 404, '副本不存在或不属于当前账号')
    try {
      const signed = await signAudioUrl(c.env.AUDIO_SIGNING_SECRET, key)
      return ok(c, { key, url: signed.url, urlExpiresAt: signed.expiresAt })
    } catch (e) {
      return fail(c, 500, e.message)
    }
  })

  // 音频读取：支持 Range（拖动进度条）、HEAD、?download=1 强制下载。
  // 注册在 /api/audio/status 之后，避免 status 被 :key 捕获。
  app.on(['GET', 'HEAD'], '/api/audio/:key', async (c) => {
    const key = c.req.param('key')
    if (!validKey(key)) return c.text('not found', 404)
    if (!c.env.DB || !c.env.DOWNLOADS) return c.text('storage not configured', 404)
    const row = await c.env.DB.prepare('SELECT * FROM audio_files WHERE audio_key = ?1').bind(key).first()
    if (!row) return c.text('not found', 404)
    // 放行条件二选一：有效的短时签名（<audio>/下载走这条），
    // 或本人登录态（fetch 类请求可带 Authorization 头）
    const signedOk = await verifyAudioSignature(
      c.env.AUDIO_SIGNING_SECRET, key, c.req.query('exp'), c.req.query('sig')
    )
    if (!signedOk) {
      const user = await requireUser(c)
      if (!user || user.id !== row.user_id) return c.text('forbidden', 403)
    }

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

// 云端音频副本的同构核心：Cloudflare Workers / Node 20+ / 浏览器三端共用。
// 只使用纯函数与标准 Web API（URL / fetch / Uint8Array），不依赖 Node 内置模块，
// 保证 Worker 打包与 WebView 导入都不会因平台差异产生分歧。
//
// 背景：第三方音乐直链会过期、被防盗链拦截或随上游调整失效。用户收藏歌曲时，
// 由服务端代为把音频抓取一份副本持久化，之后播放与下载都走这份副本。
// 本模块负责「抓之前和抓之后的安全校验」，是防止把错误页/占位图当音频存盘的关键。

export const MAX_AUDIO_BYTES = 50 * 1024 * 1024   // 单曲上限 50 MB（覆盖绝大多数 MP3/M4A，无损大文件会被拒绝）
export const MIN_AUDIO_BYTES = 8 * 1024            // 小于 8 KB 基本是错误页或空响应
export const MAX_SOURCE_REDIRECTS = 3
export const AUDIO_QUALITIES = ['standard', 'high', 'lossless']

export function normalizeAudioQuality(q) {
  return AUDIO_QUALITIES.includes(q) ? q : 'standard'
}

// ---------- 源地址安全校验（服务端代理下载必须防 SSRF） ----------
// 服务端会按用户提交的 URL 去公网抓取，若不加限制就可能被用来探测内网或攻击自身接口。

function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true
  // IPv4 私有/保留网段；也拦截十进制、八进制等混淆写法（数字主机名）
  const parts = h.split('.')
  if (parts.length === 4 && parts.every(p => /^[0-9]+$/.test(p))) {
    const n = parts.map(Number)
    if (n.some(x => x > 255)) return true
    const a = n[0], b = n[1]
    if (a === 0 || a === 127 || a === 10 || a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && (b === 168 || b === 0)) return true
    if (a === 100 && b >= 64 && b <= 127) return true   // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true // 基准测试保留段
    if (a >= 224) return true                            // 组播/保留
    return false
  }
  // 纯数字主机名（2130706433 = 127.0.0.1）一律拒绝
  if (/^[0-9]+$/.test(h)) return true
  return false
}

/**
 * 校验待抓取的源地址。
 * @param {string} raw 前端提交的 URL
 * @param {string} selfOrigin 服务端自身 origin，如 https://hutao-music.xxx.workers.dev
 *   —— 允许指向自身 /api/proxy/audio 的同源代理地址作为回退取链通道。
 * @returns {{url: string, error: string}} url 为规范化后的绝对地址；error 非空表示应拒绝
 */
export function validateSourceUrl(raw, selfOrigin = '') {
  let u
  try {
    u = new URL(String(raw || '').trim())
  } catch {
    return { url: '', error: '源地址格式不正确' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: '', error: '仅支持 http/https 源地址' }
  if (u.username || u.password) return { url: '', error: '源地址不允许携带凭据' }

  if (selfOrigin) {
    try {
      const self = new URL(selfOrigin)
      if (u.origin === self.origin && u.pathname.startsWith('/api/proxy/audio')) {
        return { url: u.toString(), error: '' }
      }
    } catch { /* selfOrigin 非法时忽略特例 */ }
  }
  if (isPrivateHost(u.hostname)) return { url: '', error: '源地址指向内网或保留地址，已拒绝' }
  return { url: u.toString(), error: '' }
}

/**
 * 跟随有限次跳转抓取源地址，每一跳都重新做安全校验，防止 302 绕过 SSRF 限制。
 * 返回最终 Response；失败时抛出带中文原因的 Error。
 */
export async function fetchAudioSource(rawUrl, { headers = {}, selfOrigin = '' } = {}) {
  let current = rawUrl
  for (let hop = 0; hop <= MAX_SOURCE_REDIRECTS; hop++) {
    const check = validateSourceUrl(current, selfOrigin)
    if (check.error) throw new Error(check.error)
    const res = await fetch(check.url, { headers, redirect: 'manual' })
    const status = res.status
    if (status >= 300 && status < 400 && res.headers.get('location')) {
      if (hop === MAX_SOURCE_REDIRECTS) throw new Error('源地址跳转次数过多')
      current = new URL(res.headers.get('location'), check.url).toString()
      continue
    }
    if (!res.ok && status !== 206) throw new Error(`源地址返回 HTTP ${status}`)
    return res
  }
  throw new Error('源地址跳转次数过多')
}

// ---------- 音频内容校验 ----------

// 明确不是音频的 MIME：错误页、JSON 接口、图片、文档
export function isRejectedContentType(type) {
  const t = String(type || '').toLowerCase().split(';')[0].trim()
  if (!t) return false  // 缺失 Content-Type 交由魔数判定
  if (t.startsWith('audio/')) return false
  if (t === 'application/octet-stream' || t === 'binary/octet-stream') return false
  if (t.startsWith('text/')) return true
  if (t.startsWith('image/')) return true
  if (t === 'application/json' || t.endsWith('+json')) return true
  if (t === 'application/pdf' || t.startsWith('application/xml') || t.endsWith('+xml')) return true
  if (t === 'application/javascript' || t === 'text/javascript') return true
  return true  // 其余未识别类型一律拒绝，宁可漏缓存也不存脏数据
}

// 已知非音频文件的魔数（沿用 lx 占位音频排查经验：曾有 image/png 伪装成 audio 的 171KB 文件）
function looksLikeNonAudio(b) {
  if (b.length < 4) return true
  const sig = (i, s) => {
    if (b.length < i + s.length) return false
    for (let j = 0; j < s.length; j++) if (b[i + j] !== s.charCodeAt(j)) return false
    return true
  }
  if (sig(0, 'PK')) return true                        // zip / apk / docx
  if (sig(0, 'PNG') || sig(0, '\x89PNG')) return true
  if (sig(0, 'GIF8') || sig(0, 'RIFF') && sig(8, 'WEBP')) return true
  if (sig(0, '%PDF')) return true
  if (sig(0, '\xFF\xD8\xFF')) return true              // JPEG
  if (sig(0, '<!DO') || sig(0, '<htm') || sig(0, '<?xm')) return true
  const first = String.fromCharCode(b[0] || 0)
  if (first === '{' || first === '[') return true      // JSON
  return false
}

/**
 * 判断字节流是否像真实音频。
 * 先认常见音频容器/帧头；未认出时若 MIME 明确是 audio/* 且不是已知非音频，
 * 仍然放行（个别 CDN 会把 m4a 包在自定义容器里）。
 */
export function looksLikeAudio(bytes, contentType = '') {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])
  if (b.length < 4) return false
  const sig = (i, s) => {
    if (b.length < i + s.length) return false
    for (let j = 0; j < s.length; j++) if (b[i + j] !== s.charCodeAt(j)) return false
    return true
  }
  const known = sig(0, 'ID3')                 // MP3 with ID3v2
    || sig(4, 'ftyp')                       // M4A / MP4 / AAC-LC
    || sig(0, 'OggS')                       // Ogg Vorbis / Opus
    || sig(0, 'fLaC')                       // FLAC
    // RIFF 必须同时带 WAVE 才算 WAV：WEBP 图片也是 RIFF 开头，原先只认 RIFF 会在
    // 这里直接判真，轮不到下面 looksLikeNonAudio 排除，等于伪装成音频的图片能入库
    || (sig(0, 'RIFF') && sig(8, 'WAVE'))
    || sig(0, '\x1A\x45\xDF\xA3')           // WebM / Matroska (EBML)
    || sig(0, '0\x26\xB2\x75')              // WMA / ASF
    || (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0)  // MP3 frame sync / AAC ADTS
  if (known) return true
  if (looksLikeNonAudio(b)) return false
  const t = String(contentType || '').toLowerCase()
  return t.startsWith('audio/')
}

/**
 * 按文件头魔数识别音频容器，返回可直接存储、下发的 MIME；识别不出返回空串。
 * 只收录整段容器头都吻合的强特征（不含只有 11 位同步字的裸 MP3 帧头——UTF-16 文本
 * 开头的 BOM「FF FE」也会撞上），所以结论足够可靠，可以用来推翻 CDN 写错的 Content-Type。
 * @param {Uint8Array} bytes 响应字节
 */
export function sniffAudioType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])
  const sig = (i, s) => {
    if (b.length < i + s.length) return false
    for (let j = 0; j < s.length; j++) if (b[i + j] !== s.charCodeAt(j)) return false
    return true
  }
  if (sig(0, 'ID3')) return 'audio/mpeg'                              // MP3（ID3v2 标签开头）
  if (sig(4, 'ftyp')) return 'audio/mp4'                              // M4A / AAC-LC
  if (sig(0, 'OggS')) return 'audio/ogg'                              // Ogg Vorbis / Opus
  if (sig(0, 'fLaC')) return 'audio/flac'                             // FLAC
  if (sig(0, 'RIFF') && sig(8, 'WAVE')) return 'audio/wav'            // WAV（RIFF+WEBP 是图片，不命中）
  if (sig(0, '\x1A\x45\xDF\xA3')) return 'audio/webm'                 // WebM / Matroska（EBML）
  if (sig(0, '0\x26\xB2\x75')) return 'audio/x-ms-wma'                // WMA / ASF
  return ''
}

/**
 * 判定抓取到的内容是不是音频，并给出应存储的 MIME。
 * 为什么先看魔数：部分平台 CDN 会把真实音频标成别的类型——实测 QQ 音乐
 * isure*.stream.qqmusic.qq.com 对海外节点返回 application/x-www-form-urlencoded（字节与
 * 国内节点拿到的完全一致），只看响应头会把真音频当成错误页拒掉，这些歌就永远固化失败。
 * 规则：魔数能明确认出音频容器就以魔数为准（顺带修正 octet-stream 之类含糊的声明）；
 * 否则维持原逻辑——声明的类型属于明确非音频则拒绝，再由 looksLikeAudio 做最后判定。
 * @param {Uint8Array} bytes 响应字节
 * @param {string} declaredType 上游声明的 content-type
 * @returns {{ contentType: string, error: string }} error 非空表示应拒绝
 */
export function resolveAudioType(bytes, declaredType) {
  const contentType = String(declaredType || '').split(';')[0].trim()
  const sniffed = sniffAudioType(bytes)
  if (sniffed) return { contentType: sniffed, error: '' }
  if (isRejectedContentType(contentType)) return { contentType, error: `源地址返回的不是音频（${contentType}）` }
  if (!looksLikeAudio(bytes, contentType)) return { contentType, error: '源地址返回的内容不是有效音频' }
  return { contentType: contentType || 'audio/mpeg', error: '' }
}

// ---------- 下载文件名与 Range ----------

export function extFromContentType(type) {
  const t = String(type || '').toLowerCase()
  if (t.includes('mp4') || t.includes('m4a') || t.includes('aac')) return '.m4a'
  if (t.includes('flac')) return '.flac'
  if (t.includes('ogg') || t.includes('opus')) return '.ogg'
  if (t.includes('wav')) return '.wav'
  if (t.includes('webm')) return '.webm'
  if (t.includes('mpeg') || t.includes('mp3')) return '.mp3'
  return '.mp3'
}

function safePart(s, max) {
  const out = []
  for (const ch of String(s || '')) {
    const code = ch.codePointAt(0)
    // 去掉 Windows/Android 非法字符与控制字符
    if (code < 32 || '\\/:*?"<>|'.includes(ch)) continue
    out.push(ch)
    if (out.length >= max) break
  }
  return out.join('').trim() || '未知'
}

export function buildAudioFileName(title, artist, contentType) {
  return `${safePart(title, 80)} - ${safePart(artist, 60)}${extFromContentType(contentType)}`
}

/**
 * 解析 Range 头：返回 { start, end, length }，或 'invalid' 表示 416，或 null 表示无 Range。
 * 支持 bytes=100-499 / bytes=100- / bytes=-500 三种形式。
 */
export function parseRangeHeader(header, size) {
  const h = String(header || '').trim()
  if (!h) return null
  if (!h.startsWith('bytes=')) return 'invalid'
  const spec = h.slice(6).split(',')[0].trim()
  const dash = spec.indexOf('-')
  if (dash < 0) return 'invalid'
  const a = spec.slice(0, dash).trim()
  const b = spec.slice(dash + 1).trim()
  let start, end
  if (a === '') {
    const suffix = Number(b)
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(a)
    if (!Number.isInteger(start) || start < 0 || start >= size) return 'invalid'
    end = b === '' ? size - 1 : Math.min(size - 1, Number(b))
    if (!Number.isInteger(end) || end < start) return 'invalid'
  }
  return { start, end, length: end - start + 1 }
}

export function contentRangeValue(start, end, size) {
  return `bytes ${start}-${end}/${size}`
}

// 单条缓存请求规范化：只保留必要字段并限长，防止超大/畸形 payload 入库
export function sanitizeCacheRequest(body) {
  const raw = body && typeof body === 'object' ? body : {}
  const platform = String(raw.platform ?? '').slice(0, 40)
  const songId = String(raw.songId ?? raw.id ?? '').slice(0, 200)
  const quality = normalizeAudioQuality(raw.quality)
  const sourceUrl = String(raw.sourceUrl ?? '').slice(0, 2048)
  const title = String(raw.title ?? '').slice(0, 200)
  const artist = String(raw.artist ?? '').slice(0, 200)
  if (!songId) return { error: '缺少歌曲 id' }
  if (!sourceUrl) return { error: '缺少可用的音频源地址' }
  return { platform, songId, quality, sourceUrl, title, artist }
}

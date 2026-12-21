// API 基地址：
// - 网页版走相对路径 /api（同源，由 Express/Nginx 转发）
// - 打包成 APK 后 WebView 加载的是本地资源，/api 会指向手机本地，必须改用线上服务器地址
// - 通过 VITE_API_BASE 构建时注入（打包 APK 时由构建命令指定，不写死在代码里）
//   注意 VITE_API_BASE 应指向服务器根地址（不含 /api），下方统一拼接
import { isNativePlatform } from '../utils/nativeMedia'
import { fetchChartsDirect } from './platformCharts'
import { fetchSongUrlDirect } from './platformSongUrl'

const API_ORIGIN = import.meta.env.VITE_API_BASE || ''
const API_BASE = `${API_ORIGIN}/api`

// 把后端返回的相对路径（/api/proxy/...）转成绝对地址：
// 网页版保持相对路径（同源），APK 里 WebView origin 是本地，必须补上服务器地址才能加载封面/音频
export function toAbsolute(url) {
  if (!url || typeof url !== 'string') return url
  if (url.startsWith('/') && !url.startsWith('//') && API_ORIGIN) return API_ORIGIN + url
  return url
}

// 读取当前网络类型（浏览器/WebView 的 Connection API）：
// 优先用连接类型（wifi/ethernet/4g...），兜底 effectiveType，尽力给出真实网络状态
function getNetworkType() {
  try {
    const conn = navigator?.connection
    if (!conn) return ''
    if (conn.type === 'wifi' || conn.type === 'ethernet') return 'wifi'
    if (conn.type === 'none') return 'offline'
    if (conn.effectiveType) {
      const et = String(conn.effectiveType)
      if (et === '4g') return '4G'
      if (et === '3g') return '3G'
      if (et === '2g' || et === 'slow-2g') return '2G'
    }
    return ''
  } catch { return '' }
}

// 统一请求封装：自动带上网络类型 header，供服务端访问日志记录真实网络状态
async function apiFetch(url, options) {
  const headers = { 'X-Network-Type': getNetworkType(), ...(options?.headers || {}) }
  return fetch(url, { ...options, headers })
}

// 榜单封面统一转绝对地址：服务端和直连层都可能返回代理相对路径
function normalizeChartCovers(data) {
  if (Array.isArray(data)) {
    data.forEach(list => {
      if (Array.isArray(list?.songs)) list.songs.forEach(s => { if (s) s.cover = toAbsolute(s.cover) })
    })
  }
  return data
}

export async function fetchCharts(platform, page) {
  // App 内优先直连平台官方 API（绕过 Cloudflare Worker，见 platformCharts.js）：
  // Worker 域名偶发慢/不可达时排行榜不再失效，直连国内平台接口本身也更快。
  // 直连失败或无数据时回退自建服务端；网页版受 CORS 限制只能走服务端。
  if (isNativePlatform()) {
    try {
      const direct = await fetchChartsDirect(platform, page)
      if (direct) return normalizeChartCovers(direct)
    } catch (e) {
      console.warn(`Direct ${platform} charts failed:`, e.message)
    }
  }
  try {
    let url = `${API_BASE}/charts?platform=${encodeURIComponent(platform)}`
    if (page && page > 1) url += `&page=${page}`
    const res = await apiFetch(url)
    const json = await res.json()
    if (json.code === 200) {
      // 榜单歌曲封面可能是代理相对路径，APK 里统一转绝对地址
      return normalizeChartCovers(json.data)
    }
    return null
  } catch (e) {
    console.warn(`Fetch ${platform} charts failed:`, e.message)
    return null
  }
}

export async function searchAll(keyword, platform, scope, page) {
  let url = `${API_BASE}/search?keyword=${encodeURIComponent(keyword)}`
  if (platform) url += `&platform=${encodeURIComponent(platform)}`
  if (scope) url += `&scope=${encodeURIComponent(scope)}`
  if (page && page > 1) url += `&page=${page}`
  try {
    const res = await apiFetch(url)
    const json = await res.json()
    if (json.code === 200) {
      const data = json.data
      // 搜索结果歌曲/歌手的封面或头像可能是代理相对路径，APK 里统一转绝对地址
      if (Array.isArray(data?.songs)) data.songs.forEach(s => { if (s) s.cover = toAbsolute(s.cover) })
      if (Array.isArray(data?.artists)) data.artists.forEach(a => { if (a) a.avatar = toAbsolute(a.avatar) })
      return data
    }
    return { songs: [], artists: [] }
  } catch (e) {
    console.warn('Search failed:', e.message)
    return { songs: [], artists: [] }
  }
}

export async function searchSongs(keyword) {
  try {
    const res = await apiFetch(`${API_BASE}/search?keyword=${encodeURIComponent(keyword)}&type=song`)
    const json = await res.json()
    if (json.code === 200) return json.data.songs || []
    return []
  } catch (e) {
    console.warn('Song search failed:', e.message)
    return []
  }
}

export async function searchArtists(keyword) {
  try {
    const res = await apiFetch(`${API_BASE}/search?keyword=${encodeURIComponent(keyword)}&type=artist`)
    const json = await res.json()
    if (json.code === 200) return json.data.artists || []
    return []
  } catch (e) {
    console.warn('Artist search failed:', e.message)
    return []
  }
}

// 单曲电台：拉一批与种子歌相似的歌曲。
// 走自建服务端代理（/api/similar）：网易云相似歌曲接口没有 CORS 头，
// 网页版浏览器直连会被拦，服务端代理后网页版与 App 共用同一份数据。
// seed 传歌曲对象：网易云的歌用 platformId 直接当种子，其它平台由服务端跨平台搜同名的网易云版本。
// 注意：该接口一次只给一批（5 首左右），电台靠「种子漂移」续播——
// 把这一批里的歌当下一轮种子再来一次，没有分页参数。
// 返回 { songs, seed, source }，source 为 simi（相似推荐）/ artist（同歌手兜底）/ none（取不到）。
// 网络失败/超时会**抛出**而不是返回空数组：调用方必须能区分「真的挖不到更多」与「这次没拉成」，
// 否则一次网络抖动就会被当成枯竭，电台再也不续拉（队列只剩同一批歌循环）。
export async function fetchSimilarSongs(seed) {
  const params = new URLSearchParams()
  if (seed?.platform) params.set('platform', seed.platform)
  if (seed?.platformId) params.set('songId', seed.platformId)
  if (seed?.title) params.set('title', seed.title)
  if (seed?.artist) params.set('artist', seed.artist)
  // 平台接口偶发十几秒才响应，这里主动超时，
  // 让按钮尽快回到可重试状态，而不是一直转圈
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await apiFetch(`${API_BASE}/similar?${params.toString()}`, { signal: controller.signal })
    const json = await res.json()
    if (json.code === 200) {
      const songs = json.data?.songs || []
      // 封面可能是代理相对路径，APK 里统一转绝对地址
      songs.forEach(s => { if (s) s.cover = toAbsolute(s.cover) })
      return { songs, seed: json.data?.seed || null, source: json.data?.source || 'none' }
    }
    // 服务端明确答复「取不到」（非网络问题）：按空结果处理，交给调用方判定是否枯竭
    return { songs: [], seed: null, source: 'none' }
  } catch (e) {
    console.warn('相似歌曲获取失败:', e.message)
    // 抛出而非吞掉：调用方据此保留重试，而不是把电台标记为已枯竭。
    // 原始 message 是浏览器英文（Failed to fetch / The user aborted a request），
    // 会原样弹给用户，这里统一换成中文；name 保留，调用方仍能区分超时与断网。
    const err = new Error(
      e?.name === 'AbortError' ? '网络较慢，电台生成超时，请重试' : '网络异常，电台启动失败，请检查网络后重试'
    )
    err.name = e?.name || 'Error'
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// 获取播放地址。quality: standard/high/lossless（音质档位，由播放器选择并持久化）。
// detect=true 时后端同时探测该歌曲可用音质，返回 { url, availableQualities }
// 1.0.8：统一返回 { url, directUrl, availableQualities }。
//   url      = /api/proxy/audio 同源代理地址（可靠但慢，穿透 Cloudflare 仅 ~17KB/s，作回退）
//   directUrl= 秒开的 CDN 直链（~6MB/s，优先使用；无 CORS 顾虑，前端设了 crossOrigin）
//   directUrl 为 null 表示该地址只适合走代理（http 混合内容 / 证书异常 / 已代理相对路径）
// 取址失败会重试一次（retries 可调，默认 1）：解析链里网易云官方接口从 Worker 出口经常 8s 超时、
// 第三方解析线路又随时会集体抽风，一次失败不代表这首歌放不了，
// 直接判失败会让电台连播时莫名把歌跳掉。
// 已有外层重试预算的调用方（如断线重连）可传 0，避免两层重试相乘拉长静默。
export async function getSongUrl(song, quality = 'standard', detect = false, retries = 1) {
  // 第三方搜索的歌曲：id 是第三方 ID，platformId 是官方 ID（用于歌词）
  // 播放时需要告诉后端使用第三方 API，但播放地址需要用官方 ID 获取
  const isThirdParty = song.isThirdParty
  // 第三方歌曲播放用 platformId（官方ID），官方歌曲播放用 platformId 或 id
  const songId = isThirdParty ? (song.platformId || song.id) : (song.platformId || song.id)
  // 胡桃搜歌曲的 platform 是目标平台标签，真实资源来源记录在 realPlatform（如网易云ID），请求播放地址需用它
  const reqPlatform = isThirdParty && song.realPlatform ? song.realPlatform : song.platform
  // 与服务端 /api/song/url 的 query 参数一一对应（直连与服务端两条路共用）；
  // title/artist/album/durationMs 供 lx 音源的同曲换源匹配使用
  const songParams = {
    platform: reqPlatform,
    id: songId,
    quality,
    detect: detect ? '1' : '',
    source: isThirdParty ? 'thirdparty' : '',
    bvid: song.bvid,
    cid: song.cid,
    auid: song.auid,
    mid: song.platformSongMid,
    mediaMid: song.platformMediaMid,
    sourceUrl: song.sourceUrl,
    musicId: song.musicId,
    title: song.title,
    artist: song.artist,
    album: song.album,
    durationMs: song.durationMs
  }

  const params = new URLSearchParams({
    platform: reqPlatform,
    id: songId
  })
  if (isThirdParty) params.set('source', 'thirdparty')
  if (quality && quality !== 'standard') params.set('quality', quality)
  if (detect) params.set('detect', '1')
  if (song.bvid) params.set('bvid', song.bvid)
  if (song.cid) params.set('cid', song.cid)
  if (song.auid) params.set('auid', song.auid)
  if (song.platformSongMid) params.set('mid', song.platformSongMid)
  if (song.platformMediaMid) params.set('mediaMid', song.platformMediaMid)
  if (song.sourceUrl) params.set('sourceUrl', song.sourceUrl)
  if (song.musicId) params.set('musicId', song.musicId)
  // 歌曲元信息：服务端/Worker 的 lx 音源兜底需要按歌名歌手做同曲换源，
  // 并按时长识别占位短音频；App 直连层早已传，这里补齐服务端回退路径
  if (song.title) params.set('title', song.title)
  if (song.artist) params.set('artist', song.artist)
  if (song.album) params.set('album', song.album)
  if (song.durationMs) params.set('durationMs', String(song.durationMs))

  // 单次取址：App 内先直连解析（绕过 Cloudflare Worker），失败再走服务端接口
  async function resolveOnce() {
    // App 内优先直连解析（绕过 Cloudflare Worker，见 platformSongUrl.js），
    // 失败时回退服务端接口；返回结构两条路完全一致。
    if (isNativePlatform()) {
      try {
        const direct = await fetchSongUrlDirect(songParams)
        if (direct && direct.url) {
          // 直连层返回的代理回退地址已带服务端域名（绝对地址），
          // directUrl 是 https CDN 直链，播放器优先直连、失败回退代理
          if (detect) return { url: direct.url, directUrl: direct.directUrl || '', availableQualities: direct.availableQualities || ['standard'] }
          return { url: direct.url, directUrl: direct.directUrl || '' }
        }
      } catch (e) {
        console.warn('Direct song url failed:', e.message)
      }
    }

    try {
      const res = await apiFetch(`${API_BASE}/song/url?${params}`)
      const json = await res.json()
      if (json.code === 200 && json.data?.url) {
        // 代理地址与直链都要转绝对：APK 里 WebView origin 是本地，相对路径无法加载
        const url = toAbsolute(json.data.url)
        const directUrl = json.data.directUrl ? toAbsolute(json.data.directUrl) : ''
        // 统一返回对象结构，调用方取 url / directUrl；detect 时附带可用音质列表
        if (detect) return { url, directUrl, availableQualities: json.data.availableQualities || ['standard'] }
        return { url, directUrl }
      }
    } catch (e) {
      console.warn('Get song URL failed:', e.message)
    }
    return null
  }

  // 最多执行 retries + 1 次取址：默认 1 次重试，retries=0 时只取一次
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await resolveOnce()
    if (res?.url) return res
    // 第一次没取到：等一下再试一次（上游接口/第三方线路常有短暂抖动）
    if (attempt < retries) await new Promise(r => setTimeout(r, 600))
  }

  // 拿不到真实音频时返回空，由播放器提示"无法获取"并跳下一首，不再回退 demo
  if (detect) return { url: null, directUrl: '', availableQualities: ['standard'] }
  return { url: null, directUrl: '' }
}

export async function getLyrics(song) {
  const platform = song.isThirdParty && song.realPlatform ? song.realPlatform : song.platform
  const params = new URLSearchParams({ platform, id: song.platformId || song.id })
  if (song.platformSongMid) params.set('mid', song.platformSongMid)
  if (song.lyricUrl) params.set('lyricUrl', song.lyricUrl)
  // 酷狗官方歌词接口需要歌曲时长（毫秒）
  if (platform === '酷狗音乐' && song.durationMs) params.set('timelength', song.durationMs)
  try {
    const res = await apiFetch(`${API_BASE}/song/lyrics?${params}`)
    const json = await res.json()
    if (json.code === 200 && json.data) return json.data
    return { lyrics: '', transLyrics: '' }
  } catch {
    return { lyrics: '', transLyrics: '' }
  }
}

// 获取歌手歌曲。artistName 可选，供 B站/抖音/咪咕等需按歌手名辅助搜索的平台使用；
// page 用于咪咕分页加载。返回 { songs, hasMore }
export async function fetchLatestVersion() {
  try {
    const res = await apiFetch(`${API_ORIGIN}/api/version`)
    const json = await res.json()
    if (json.code === 200 && json.data?.version) {
      return {
        version: String(json.data.version),
        apkUrl: toAbsolute(json.data.apkUrl),
        notes: json.data.notes || ''
      }
    }
  } catch (e) {
    console.warn('Fetch latest version failed:', e.message)
  }
  return null
}

export async function thirdPartySearch(keyword, platform) {
  let url = `${API_BASE}/search/thirdparty?keyword=${encodeURIComponent(keyword)}`
  if (platform) url += `&platform=${encodeURIComponent(platform)}`
  try {
    const res = await apiFetch(url)
    const json = await res.json()
    if (json.code === 200) {
      const data = json.data
      if (Array.isArray(data?.songs)) data.songs.forEach(s => { if (s) s.cover = toAbsolute(s.cover) })
      return data
    }
    return { songs: [] }
  } catch (e) {
    console.warn('Third-party search failed:', e.message)
    return { songs: [] }
  }
}

export async function getArtistSongs(platform, artistId, artistName, page = 1) {
  let url = `${API_BASE}/song/artist?platform=${encodeURIComponent(platform)}&artistId=${encodeURIComponent(artistId)}`
  if (artistName) url += `&name=${encodeURIComponent(artistName)}`
  if (page && page > 1) url += `&page=${page}`
  try {
    const res = await apiFetch(url)
    const json = await res.json()
    if (json.code === 200) {
      // 歌手歌曲封面可能是代理相对路径，APK 里统一转绝对地址
      const data = json.data
      if (Array.isArray(data?.songs)) data.songs.forEach(s => { if (s) s.cover = toAbsolute(s.cover) })
      return data
    }
    return { songs: [], hasMore: false }
  } catch (e) {
    console.warn('Get artist songs failed:', e.message)
    return { songs: [], hasMore: false }
  }
}

// 听歌识曲：上传一段 16k 单声道 WAV（二进制请求体），后端返回听到的歌词与候选歌曲，
// 规则见 shared/recognize-core.js。signal 供识曲面板关闭时中断未完成的请求。
// 与本文件其它接口不同，这里把错误抛给调用方：面板需要区分「额度用完 / 服务未配置」
// 这类继续听也没用的失败（带 status）和普通网络失败
export async function recognizeAudio(wav, signal) {
  let res
  try {
    res = await apiFetch(`${API_BASE}/recognize`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav, signal })
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    throw new Error('网络异常，识别失败')
  }
  let json = null
  try { json = await res.json() } catch { /* 非 JSON 响应统一按请求失败处理 */ }
  if (!res.ok || !json || json.code !== 200) {
    throw Object.assign(new Error(json?.message || `识别失败（${res.status}）`), { status: res.status })
  }
  return json.data
}

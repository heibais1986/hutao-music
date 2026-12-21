import axios from 'axios'
import { neteaseThirdPartyApis } from './hutao-netease.js'
import { fetchWithFallback } from './thirdPartyApis.js'

const BASE = 'https://music.163.com/api'

const headers = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://music.163.com/',
  'Origin': 'https://music.163.com'
}

const KNOWN_LISTS = [
  { id: 3778678, name: '云音乐热歌榜' },
  { id: 3779629, name: '云音乐新歌榜' },
  { id: 19723756, name: '云音乐飙升榜' },
  { id: 2884035, name: '云音乐原创榜' }
]

const cookieHeaders = {
  ...headers,
  'Cookie': 'appver=2.0.2; os=pc; osver=10.0; MUSIC_U=; __remember_me=true'
}

async function getPlaylist(id) {
  try {
    const endpoints = [
      { url: `${BASE}/playlist/detail`, params: { id } },
      { url: `${BASE}/v3/playlist/detail`, params: { id, n: 50, s: 0, t: -1 } },
      { url: `https://music.163.com/api/v3/playlist/detail`, params: { id, n: 50, s: 0, t: -1 } }
    ]
    // 并行请求3个备用端点，取第一个成功的，代替串行重试
    const results = await Promise.allSettled(
      endpoints.map(ep => axios.get(ep.url, { headers: cookieHeaders, params: ep.params, timeout: 8000 }))
    )
    let data = null
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.data?.code === 200) { data = r.value.data; break }
    }
    if (!data) {
      console.error(`NetEase playlist ${id}: all endpoints failed`)
      return null
    }
    const rawTracks = data?.result?.tracks || data?.playlist?.tracks || data?.songs || []
    if (!rawTracks.length) {
      console.error(`NetEase playlist ${id} no tracks, keys:`, Object.keys(data?.result || data?.playlist || data || {}))
      return null
    }
    return rawTracks.map(track => ({
      id: `netease_${track.id}`,
      platformId: String(track.id),
      title: track.name,
      artist: (track.ar || track.artists || []).map(a => a.name || a).join(' / '),
      artistId: (track.ar?.[0]?.id || track.artists?.[0]?.id) ? `netease_artist_${(track.ar?.[0]?.id || track.artists?.[0]?.id)}` : '',
      album: track.al?.name || track.album?.name || '',
      cover: track.al?.picUrl || track.album?.picUrl || '',
      duration: formatDuration(track.dt || track.duration),
      durationMs: track.dt || track.duration || 0,
      platform: '网易云音乐',
      audioUrl: '',
      vip: track.fee === 1 || track.fee === 4,
      platformIdNum: track.id
    }))
  } catch (e) {
    console.error(`NetEase playlist ${id} error:`, e.message)
    return null
  }
}

export async function getToplist() {
  try {
    // 改为并行请求4个榜单，代替原来串行
    const results = await Promise.allSettled(KNOWN_LISTS.map(list =>
      getPlaylist(list.id).then(songs => songs?.length ? { name: list.name, cover: songs[0]?.cover || '', songs } : null)
    ))
    const result = results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value)
    return result.length ? result : null
  } catch (e) {
    console.error('NetEase toplist error:', e.message)
    return null
  }
}

// 把 cloudsearch 返回的歌曲（ar/al 小写字段，老接口才是 artists/album）转成前端通用的歌曲结构。
// 歌曲搜索与歌词搜索共用，两处字段含义完全一致
function mapCloudSong(track) {
  const al = track.al || track.album || {}
  const ar = track.ar || track.artists || []
  return {
    id: `netease_${track.id}`,
    platformId: String(track.id),
    title: track.name,
    artist: ar.map(a => a.name).join(' / '),
    artistId: ar[0]?.id ? `netease_artist_${ar[0].id}` : '',
    album: al.name || '',
    cover: al.picUrl || '',
    duration: formatDuration(track.duration || track.dt),
    durationMs: track.duration || track.dt || 0,
    platform: '网易云音乐',
    audioUrl: '',
    vip: track.fee === 1 || track.fee === 4,
    platformIdNum: track.id
  }
}

export async function searchSongs(keyword, limit = 50) {
  try {
    // 用 cloudsearch 接口：返回歌曲带 al.picUrl 封面（search/get/web 的 album 只有 name 没有图）
    const { data } = await axios.post(`${BASE}/cloudsearch/pc?type=1&s=${encodeURIComponent(keyword)}&offset=0&limit=${limit}`, {}, {
      headers: { ...headers, 'Cookie': 'appver=2.0.2' },
      timeout: 8000
    })
    if (data.code !== 200 || !data.result?.songs) return []
    return data.result.songs.slice(0, limit).map(mapCloudSong)
  } catch (e) {
    console.error('NetEase search error:', e.message)
    return []
  }
}

// 相似歌曲（单曲电台用）：POST /api/v1/discovery/simiSong，免登录可用。
// 接口返回旧版字段结构（ar/al/dt/fee），mapCloudSong 已兼容这两种字段名。
// 注意：该接口写死最多返回 5 首，limit 给再大也只有 5 首，且 offset 参数无效
// （实测 offset 0/5/10 全部返回同一批），所以电台靠「种子漂移」续播：把新拿到的歌当下一轮种子。
export async function getSimilarSongs(songId) {
  try {
    const body = new URLSearchParams({
      songid: String(songId),
      limit: '5',
      offset: '0'
    }).toString()
    const { data } = await axios.post('https://music.163.com/api/v1/discovery/simiSong', body, {
      headers: { ...cookieHeaders, 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 8000
    })
    if (data?.code !== 200) return []
    const songs = data?.songs || []
    return songs.map(mapCloudSong).filter(s => s?.id)
  } catch (e) {
    console.error('NetEase simiSong error:', e.message)
    return []
  }
}

// 跨平台种子解析：其它平台的歌（抖音/QQ/酷狗…）在网易云没有 id，
// 先用「歌名 + 歌手」在网易云搜出同一首那版，作为相似推荐的种子。
// 匹配优先级：标题与歌手都对上 > 只标题对上 > 标题近似（忽略括号/版本后缀）且歌手对上 > 歌手对得上 > 第一条。

// 归一化歌名：去掉括号里的补充说明（Live/ remix/ 2022 等）与「·」「-」后的版本后缀，
// 再去掉空白与大小写差异，让「漠河舞厅」和「漠河舞厅·2022」能匹配上
function normalizeTitle(title) {
  return (title || '')
    .replace(/[（(\[【].*?[)）\]】]/g, '')
    .split(/[·・]/)[0]
    .replace(/\s+/g, '')
    .toLowerCase()
}

// 归一化歌手：多歌手只取第一个（"A / B" 取 A），去掉空白
function normalizeArtist(artist) {
  return (artist || '').split('/')[0].replace(/\s+/g, '').toLowerCase()
}

export async function resolveSeedSong(title, artist) {
  const t = (title || '').trim()
  const a = (artist || '').trim()
  if (!t && !a) return null
  const songs = await searchSongs(`${t} ${a}`.trim(), 10)
  if (!songs.length) return null

  const nt = normalizeTitle(t)
  const na = normalizeArtist(a)
  const titleHit = (s) => normalizeTitle(s.title) === nt
  const nearTitleHit = (s) => {
    const st = normalizeTitle(s.title)
    return !!nt && !!st && (st.includes(nt) || nt.includes(st))
  }
  const artistHit = (s) => !!na && normalizeArtist(s.artist).includes(na)

  const hit = songs.find(s => titleHit(s) && artistHit(s))
    || songs.find(s => titleHit(s))
    || songs.find(s => nearTitleHit(s) && artistHit(s))
    || songs.find(s => artistHit(s))
    || songs.find(s => nearTitleHit(s))
    || songs[0]
  return hit
}

// 歌词搜索（听歌识曲用）：cloudsearch 的 type=1006 按歌词内容匹配，返回结构与歌曲搜索相同。
// 与 searchSongs 分开实现：type=1 是综合搜索（以歌名/歌手为主），拿一整句歌词去搜基本搜不到
export async function searchSongsByLyrics(keyword, limit = 30) {
  try {
    const { data } = await axios.post(`${BASE}/cloudsearch/pc?type=1006&s=${encodeURIComponent(keyword)}&offset=0&limit=${limit}`, {}, {
      headers: { ...headers, 'Cookie': 'appver=2.0.2' },
      timeout: 8000
    })
    if (data.code !== 200 || !data.result?.songs) return []
    return data.result.songs.slice(0, limit).map(mapCloudSong)
  } catch (e) {
    console.error('NetEase lyric search error:', e.message)
    return []
  }
}

export async function searchArtists(keyword) {
  try {
    const { data } = await axios.get(`${BASE}/search/get/web`, {
      headers: { ...headers, 'Cookie': 'appver=2.0.2' },
      params: { s: keyword, type: 100, offset: 0, total: 'true', limit: 20 }
    })
    if (data.code !== 200 || !data.result?.artists) return []
    return data.result.artists.map(a => ({
      id: `netease_artist_${a.id}`,
      platformId: a.id,
      name: a.name,
      avatar: a.img1v1Url || a.picUrl || '',
      region: a.transNames?.length ? '华语' : '未知',
      genre: '流行',
      fans: a.fansCount || 0,
      songCount: a.musicSize || 0,
      platform: '网易云音乐'
    }))
  } catch (e) {
    console.error('NetEase artist search error:', e.message)
    return []
  }
}

// 获取网易云歌手歌曲：/api/v1/artist 接口不支持 offset 分页（固定返回前 50 首），
// 因此改用歌曲搜索接口(cloudsearch)按歌手名分页（每页 50 首）；无歌手名时退回详情接口取前 50 首
// timeout：单曲电台兜底时传更小的值，避免整条请求被拖太久
export async function getArtistSongs(artistId, artistName, page = 1, timeout = 8000) {
  try {
    let tracks = []
    let hasMore = false
    const offset = (page - 1) * 50
    if (artistName) {
      // 用歌曲搜索代替歌手详情接口，支持 offset 翻页；返回按歌手名过滤确保准确性
      const { data } = await axios.post(`${BASE}/cloudsearch/pc?type=1&s=${encodeURIComponent(artistName)}&offset=${offset}&limit=50`, {}, {
        headers: { ...headers, 'Cookie': 'appver=2.0.2' },
        timeout
      })
      const songs = data?.result?.songs || []
      const songCount = data?.result?.songCount || 0
      // 过滤掉非该歌手的歌曲（合唱等），保证列表属于当前歌手；
      // 注意 cloudsearch 返回字段是 ar/al（详情接口才是 artists/album）
      tracks = songs.filter(t => (t.ar || t.artists || []).some(a => a.name === artistName))
      // 依据接口返回的总数判断是否还有下一页（offset 累计 + 本页条数 小于 总数）
      hasMore = offset + songs.length < songCount
    } else {
      // 无歌手名时退回详情接口，取前 50 首，不支持分页
      const { data } = await axios.get(`https://music.163.com/api/v1/artist/${artistId}`, {
        headers: { ...headers, 'Cookie': 'appver=2.0.2' }
      })
      tracks = data.code === 200 ? (data.hotSongs || []).slice(0, 50) : []
    }
    const songs = tracks.map(track => {
      // cloudsearch(ar/al) 与详情接口(artists/album) 字段不同，这里做兼容
      const ar = track.ar || track.artists || []
      const al = track.al || track.album || {}
      const dur = track.dt || track.duration || 0
      return {
        id: `netease_${track.id}`,
        platformId: String(track.id),
        title: track.name,
        artist: ar.map(a => a.name).join(' / '),
        artistId: `netease_artist_${ar[0]?.id || ''}`,
        album: al.name || '',
        cover: al.picUrl || '',
        duration: formatDuration(dur),
        durationMs: dur,
        platform: '网易云音乐',
        audioUrl: '',
        vip: track.fee === 1 || track.fee === 4,
        platformIdNum: track.id
      }
    })
    return { songs, hasMore }
  } catch (e) {
    console.error('NetEase artist songs error:', e.message)
    return { songs: [], hasMore: false }
  }
}

// 网易云音质档位映射：br 参数 128000=标准 320000=高音质 999000=无损（该曲无无损时接口自动回落）
const BR_MAP = { standard: 128000, high: 320000, lossless: 999000 }

export async function getSongUrl(id, quality = 'standard') {
  // 1. 先尝试官方 API
  try {
    const { data } = await axios.get(`https://music.163.com/api/song/enhance/player/url`, {
      headers: cookieHeaders,
      params: { ids: `[${id}]`, br: BR_MAP[quality] || 128000 },
      timeout: 8000
    })
    if (data.code === 200 && data.data?.[0]?.url) {
      return data.data[0].url
    }
  } catch (e) {
    console.error('NetEase official API error:', e.message)
  }

  // 2. 官方 API 失败时，使用第三方 API
  console.log(`[NetEase] Official API failed for ${id}, trying third-party APIs...`)
  const result = await fetchWithFallback(neteaseThirdPartyApis, id, quality)
  return result?.url || null
}

// 音质探测结果缓存：同一首歌 5 分钟内复用。
// 预取下一首、切歌命中预取地址、断线重连都会对同一首歌重新取址，每次 detect=1 都要打
// 3 档官方（Worker 出口常 8s 超时）+ 2 档第三方探测；不缓存时一套流程重复跑好几轮。
// 上限内只在写入时清理过期条目，避免长驻 Worker 进程的内存无界增长。
const DETECT_CACHE_TTL = 5 * 60 * 1000
const DETECT_CACHE_MAX = 200
const detectCache = new Map()

// 探测歌曲实际可用的音质档位（带 5 分钟缓存）：无损需接口返回 level 为 lossless/hires，
// 否则 999000 只是回落到高音质，不视为有真无损
export async function detectQualities(id) {
  const key = String(id)
  const hit = detectCache.get(key)
  if (hit && Date.now() - hit.at < DETECT_CACHE_TTL) return hit.list
  const list = await detectQualitiesUncached(id)
  detectCache.set(key, { list, at: Date.now() })
  if (detectCache.size > DETECT_CACHE_MAX) {
    const now = Date.now()
    for (const [k, v] of detectCache) {
      if (now - v.at >= DETECT_CACHE_TTL) detectCache.delete(k)
    }
  }
  return list
}

// 实际探测逻辑（不走缓存）：官方 3 档 + 第三方 2 档并发探测
async function detectQualitiesUncached(id) {
  const result = []
  // 三档并发探测：串行时每档都要等满官方接口的 8s 超时（Worker 出口常常连不上网易云），
  // 三档串起来要 24s，白白拖慢整首歌的取址；并发后只等最慢的那一档。
  const probes = [
    { q: 'lossless', br: 999000, needLevel: ['lossless', 'hires', 'jyeffect', 'jymaster'] },
    { q: 'high', br: 320000 },
    { q: 'standard', br: 128000 }
  ]
  try {
    const settled = await Promise.allSettled(probes.map(async (p) => {
      const { data } = await axios.get(`https://music.163.com/api/song/enhance/player/url`, {
        headers: cookieHeaders,
        params: { ids: `[${id}]`, br: p.br },
        timeout: 8000
      })
      const u = data?.data?.[0]
      if (u?.url && (!p.needLevel || p.needLevel.includes(u.level))) return p.q
      return null
    }))
    for (const [i, s] of settled.entries()) {
      if (s.status === 'rejected') {
        // allSettled 不会把单档失败再抛出来，这里不记日志的话整档超时会完全无迹可查
        console.warn(`NetEase detect quality failed (${probes[i].q}):`, s.reason?.message || s.reason)
        continue
      }
      if (s.value) result.push(s.value)
    }
  } catch (e) {
    console.error('NetEase detect qualities error:', e.message)
  }
  // 音质菜单统一按 标准 → 高音质 → 无损 的顺序展示
  const ordered = () => ['standard', 'high', 'lossless'].filter(q => result.includes(q))
  if (result.length >= 2) return ordered()
  // 官方 API 探测结果不足时，用第三方 API 补充探测。
  // meting-url 不区分 level（对任意音质都返回同一个 302 地址），若参与补探测会把
  // high/lossless 一并误判为可用，故只用支持音质档位的线路探测；
  // 公共解析接口的无损档多为回落/假无损，补探测阶段不声称「无损」，
  // 只补 high 与 standard，避免菜单出现无法兑现的档位
  const qualityAwareApis = neteaseThirdPartyApis.filter(api => api.name !== 'meting-url')
  const thirdPartyProbes = [
    { q: 'high', level: 'exhigh' },
    { q: 'standard', level: 'standard' }
  ]
  // 两档同样并发：第三方线路各自 5s 超时，串起来要 10s
  const settled = await Promise.allSettled(thirdPartyProbes.map(async (p) => {
    if (result.includes(p.q)) return null
    try {
      const probeResult = await Promise.race([
        fetchWithFallback(qualityAwareApis, id, p.level),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
      ])
      return probeResult?.url ? p.q : null
    } catch (e) {
      // 单档第三方探测失败：留档位与原因，避免「为什么没有高音质」无从排查
      console.warn(`NetEase detect third-party quality failed (${p.q}):`, e?.message || e)
      return null
    }
  }))
  for (const s of settled) {
    if (s.status === 'fulfilled' && s.value) result.push(s.value)
  }
  // standard 是最低档，官方探测全挂时也要保证菜单里有默认档
  if (!result.includes('standard')) result.push('standard')
  return ordered()
}

export async function getLyrics(id) {
  try {
    const { data } = await axios.get(`https://music.163.com/api/song/lyric`, {
      headers: cookieHeaders,
      // os=pc + lv=-1 才能取到歌词；lv=1 对部分歌曲（如翻唱/有声内容）会返回空
      params: { id, os: 'pc', lv: -1, kv: -1, tv: -1 }
    })
    if (data.code !== 200) return null
    return {
      lyrics: data.lrc?.lyric || '',
      transLyrics: data.tlyric?.lyric || ''
    }
  } catch (e) {
    console.error('NetEase lyrics error:', e.message)
    return null
  }
}

function formatDuration(ms) {
  if (!ms) return '0:00'
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const sec = s % 60
  return `${m}:${sec.toString().padStart(2, '0')}`
}

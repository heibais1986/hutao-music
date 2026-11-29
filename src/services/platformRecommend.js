// 猜你想听：基于本地听歌历史的相似歌曲推荐（纯客户端，无登录体系）。
// 数据源（免登录，已实测验证）：
// - 相似歌曲：POST music.163.com/api/v1/discovery/simiSong（songid/limit/offset），
//   以本地最近播放+收藏的网易云歌曲为种子，每个种子拉一批相似歌曲；
// - 个性化新歌：GET music.163.com/api/personalized/newsong，冷启动兜底与新鲜度补充。
// 原生环境由 axios 垫片走 CapacitorHttp 直连（无 CORS），不依赖自建服务端。
// 局限：QQ/酷狗/咪咕的相似歌曲接口无公开实现，非网易云种子改用
// "同歌手热门歌曲"类推荐暂未接入，先以网易云种子为主。
import axios from 'axios'
import { getRecentPlays, getFavorites } from '../utils/storage'

const SIMI_URL = 'https://music.163.com/api/v1/discovery/simiSong'
const NEWSONG_URL = 'https://music.163.com/api/personalized/newsong'

// 与 server/services/netease.js 相同的请求头（实测免登录可用）
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://music.163.com/',
  'Cookie': 'appver=2.0.2; os=pc; osver=10.0; MUSIC_U=; __remember_me=true'
}

const SEED_LIMIT = 4       // 参与推荐的种子歌曲数（最近播放优先）
const SONGS_PER_SEED = 12  // 每个种子拉取的相似歌曲数
const TARGET_COUNT = 24    // 最终推荐的条数上限

// "换一批"轮转偏移：每次调用自增，各种子向后翻页，避免每次出现同一批推荐
let pageOffset = 0

// 毫秒时长 → M:SS（与 netease.js 的展示格式一致）
function formatDuration(ms) {
  const total = Math.floor((ms || 0) / 1000)
  if (!total || isNaN(total)) return ''
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// simiSong/personalized 返回旧版歌曲字段（artists/album），
// 统一映射成 App 通用歌曲结构（与 netease.js 的映射保持一致），并附推荐理由
function mapNeteaseTrack(track, reason) {
  if (!track?.id) return null
  const artists = track.ar || track.artists || []
  const album = track.al || track.album || {}
  return {
    id: `netease_${track.id}`,
    platformId: String(track.id),
    title: track.name || '',
    artist: artists.map(a => a.name || a).join(' / '),
    artistId: artists[0]?.id ? `netease_artist_${artists[0].id}` : '',
    album: album.name || '',
    cover: album.picUrl || '',
    duration: formatDuration(track.dt || track.duration),
    durationMs: track.dt || track.duration || 0,
    platform: '网易云音乐',
    audioUrl: '',
    vip: track.fee === 1 || track.fee === 4,
    platformIdNum: track.id,
    reason: reason || ''
  }
}

// 收集种子：最近播放 + 收藏里的网易云歌曲（去重，最近播放优先，封顶 SEED_LIMIT）
async function collectSeeds() {
  const [recent, favorites] = await Promise.all([getRecentPlays(), getFavorites()])
  const pool = [...(recent || []), ...(favorites || [])]
  const seen = new Set()
  const seeds = []
  for (const song of pool) {
    if (song?.platform === '网易云音乐' && song.platformId && !seen.has(song.platformId)) {
      seen.add(song.platformId)
      seeds.push(song)
      if (seeds.length >= SEED_LIMIT) break
    }
  }
  return seeds
}

// 拉取单个种子的相似歌曲列表（失败返回空数组，不影响其他种子）
async function fetchSimilar(songId, offset, reason) {
  try {
    // 网易云此接口要求表单编码；垫片会把 URLSearchParams 转成原始字符串发送
    const body = new URLSearchParams({
      songid: String(songId),
      limit: String(SONGS_PER_SEED),
      offset: String(offset)
    }).toString()
    const res = await axios.post(SIMI_URL, body, {
      headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 8000
    })
    const songs = res.data?.songs || []
    return songs.map(t => mapNeteaseTrack(t, reason)).filter(Boolean)
  } catch (e) {
    console.warn(`相似歌曲 ${songId} 获取失败:`, e.message)
    return []
  }
}

// 个性化新歌（免登录），冷启动与数量不足时补充
async function fetchNewSongs(reason) {
  try {
    const res = await axios.get(`${NEWSONG_URL}?limit=15`, { headers: HEADERS, timeout: 8000 })
    const result = res.data?.result || []
    // result 项自带 song 字段（旧版格式），个别只有外层 name/picUrl 时跳过
    return result.map(r => mapNeteaseTrack(r?.song, reason)).filter(Boolean)
  } catch (e) {
    console.warn('个性化新歌获取失败:', e.message)
    return []
  }
}

/**
 * 猜你想听：生成一批推荐歌曲。
 * - 有网易云种子：并发拉每个种子的相似歌曲，跨种子去重、剔除种子本身
 *   与近期已听过的歌曲，数量不足时混入个性化新歌；
 * - 冷启动（无听歌历史）：只推荐个性化新歌；
 * - 每次调用 pageOffset 自增翻页，支持"换一批"。
 * @returns {Promise<Array>} 歌曲数组（每项带 reason 推荐理由），失败返回 []
 */
export async function fetchGuessYouLike() {
  const seeds = await collectSeeds()
  const seedIds = new Set(seeds.map(s => s.platformId))
  // 最近播放/收藏里的所有网易云歌曲都要从推荐结果中剔除（不只种子），
  // 避免推荐出用户刚听过的歌
  const skipIds = new Set()
  {
    const [recent, favorites] = await Promise.all([getRecentPlays(), getFavorites()])
    for (const song of [...(recent || []), ...(favorites || [])]) {
      if (song?.platformId) skipIds.add(`netease_${song.platformId}`)
    }
  }
  const offset = pageOffset * SONGS_PER_SEED
  const recommended = []

  if (seeds.length) {
    const groups = await Promise.all(seeds.map(seed =>
      fetchSimilar(seed.platformId, offset, `因为你听过《${seed.title}》`)
    ))
    const seen = new Set()
    for (const group of groups) {
      for (const song of group) {
        if (!song || seen.has(song.id) || skipIds.has(song.id) || seedIds.has(song.platformId)) continue
        seen.add(song.id)
        recommended.push(song)
      }
    }
  }
  pageOffset++

  // 相似歌曲不足时混入个性化新歌补齐；有种子时也保证有一定的新鲜度
  if (recommended.length < TARGET_COUNT) {
    const newSongs = await fetchNewSongs(seeds.length ? '新歌推荐' : '猜你喜欢')
    const seen = new Set(recommended.map(s => s.id))
    for (const song of newSongs) {
      if (skipIds.has(song.id) || seen.has(song.id)) continue
      seen.add(song.id)
      recommended.push(song)
      if (recommended.length >= TARGET_COUNT) break
    }
  } else if (recommended.length > TARGET_COUNT) {
    recommended.length = TARGET_COUNT
  }
  return recommended
}

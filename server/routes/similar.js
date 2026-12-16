// 单曲电台接口：以一首歌为种子，返回一批相似歌曲。
//
// 为什么放在服务端：网易云的相似歌曲接口（simiSong）没有 CORS 头，
// 网页版浏览器直连会被拦；App 内虽然能直连，但网页版用户同样需要这个功能，
// 所以统一由服务端代理，网页版与 App 走同一条链路、同一份数据。
//
// 接口特性（实测）：simiSong 一次最多返回 5 首，offset 参数无效（翻页拿到的还是同一批），
// 所以电台靠「种子漂移」续播——把这一批里的歌当成下一轮的种子继续往下挖，
// 一次只返回一批，由前端在队列快播完时再来要下一批。
//
// 种子歌跨平台的情况：抖音/QQ/酷狗等平台的歌在网易云没有歌曲 id，
// 服务端会先用「歌名 + 歌手」在网易云搜出同一首那版作为种子（resolveSeedSong）。
import { Router } from 'express'
import * as netease from '../services/netease.js'

const router = Router()

// 歌手维度兜底时最多取几首（同歌手的其他歌曲）
const ARTIST_FALLBACK_LIMIT = 10

router.get('/', async (req, res) => {
  const { platform, songId, title, artist } = req.query

  try {
    let seed = null
    if (platform === '网易云音乐' && songId) {
      // 本身就是网易云的歌，直接用它当种子
      seed = { id: String(songId), title: title || '', artist: artist || '' }
    } else {
      // 其它平台：先在网易云搜出对应的那首作为种子
      const found = await netease.resolveSeedSong(title, artist)
      if (!found) {
        return res.json({ code: 200, data: { songs: [], seed: null, source: 'none' } })
      }
      seed = { id: found.platformId, title: found.title, artist: found.artist }
    }

    // 第一优先：网易云的相似歌曲（最多 5 首）
    let songs = await netease.getSimilarSongs(seed.id)
    let source = 'simi'

    // 兜底：有些歌（如部分老歌/VIP）拿不到相似推荐，改用「同歌手的其他歌曲」顶上，
    // 保证电台不会因为一颗种子就整条断掉
    if (!songs.length && seed.artist) {
      // getArtistSongs 返回 { songs, hasMore }，这里只要 songs；
      // 兜底请求超时压到 4 秒，避免整条接口被拖成十几秒
      const artistResult = await netease.getArtistSongs('', seed.artist, 1, 4000)
      songs = (artistResult?.songs || [])
        .filter(s => s.platformId !== seed.id && s.title !== seed.title)
        .slice(0, ARTIST_FALLBACK_LIMIT)
      source = songs.length ? 'artist' : 'none'
    } else if (!songs.length) {
      source = 'none'
    }

    // 给每首歌带上推荐理由，播放列表与卡片上都能显示来源
    const reason = source === 'artist'
      ? `同歌手《${seed.artist}》的其他歌曲`
      : `与《${seed.title || seed.artist}》相似`
    res.json({
      code: 200,
      data: {
        songs: songs.map(s => ({ ...s, reason })),
        seed,
        source
      }
    })
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message })
  }
})

export default router

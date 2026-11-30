import axios from 'axios'
import https from 'https'

// 公共请求头
const headers = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36'
}

// QQ 音质映射：部分仍活着的第三方接口用 320k/flac 这类档位名
const QQ_QUALITY_MAP = { standard: '320k', high: 'flac', lossless: 'flac24bit' }

// 判断是否为可播放的音频直链：排除详情页、html 页面和解密接口地址。
// 部分接口失败时会把 y.qq.com 歌曲详情页或 ?action=decrypt 的解密入口塞进 url 字段，
// 旧逻辑只看 http 前缀会误判成功，前端拿到后依然无法播放。
function isAudioDirectUrl(url) {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  const badPatterns = [
    /y\.qq\.com\/(?:n|v8)/i,            // QQ音乐详情页
    /\.html?(?:\?|$)/i,                // html 页面
    /[?&]action=decrypt(?:&|$)/i       // QMC2 加密文件的解密入口，非音频
  ]
  return !badPatterns.some(re => re.test(url))
}

// 从多个候选字段里取第一个可播放直链，兼容各接口 url/music_url/data.url 等命名差异。
// 参数：任意数量的候选值；返回首个合法音频直链，都不合法时返回 null
function firstPlayableUrl(...values) {
  for (const v of values) {
    if (isAudioDirectUrl(v)) return v
  }
  return null
}

// 按音质档位从扁平字段中挑播放地址（tang / hk0 一类接口返回
// song_play_url_sq / _pq / _hq / _standard 等平铺字段）。
// 参数：d - 接口响应对象；quality - standard/high/lossless；返回地址或 null
function pickFlatPlayUrl(d, quality) {
  const order = {
    lossless: ['song_play_url_sq', 'song_play_url_pq', 'song_play_url_hq', 'song_play_url_standard', 'song_play_url'],
    high: ['song_play_url_hq', 'song_play_url_sq', 'song_play_url_standard', 'song_play_url'],
    standard: ['song_play_url_standard', 'song_play_url_hq', 'song_play_url']
  }
  for (const key of order[quality] || order.standard) {
    if (isAudioDirectUrl(d[key])) return d[key]
  }
  return null
}

// QQ 音乐第三方解析线路。
// 【2026-11-30 修复】实测官方 vkey 接口匿名请求已被风控（retcode 104009 invalidq），
// 所有歌曲都拿不到 purl，播放完全依赖第三方解析；而原有 12 条线路里
// 唯一还能解析 VIP 的 xunhuisi 因字段名写错被判失败，导致 QQ VIP 歌曲整体无法播放。
// 因此：修正字段与参数 → 把实测可用线路提到最前 → 已失效线路降为「备用」并缩短超时，
// 保证正常情况下一次请求即返回，不再逐条空等。
export const qqThirdPartyApis = [
  // ==================== 实测可用线路（优先级从高到低） ====================

  // xunhuisi：目前唯一稳定可用的线路，返回 QQ 官方 CDN 直链（C400/C600 m4a，带 vkey），
  // 实测对 VIP 歌曲与免费歌曲都能解析，且 206 Range 请求可正常取到音频字节。
  // 注意：br=flac 返回的是 QMC2 加密文件的解密接口地址，播放器无法直接加载，
  // 因此无损档直接返回空，由上层降级到高音质/标准音质。
  {
    name: 'xunhuisi',
    // 该线路偶发 5~6 秒才返回，单独放宽兜底包装的等待时间，
    // 避免被通用 5 秒超时误判失败后降级到低音质/失效线路
    timeout: 7000,
    fetch: async (id, quality) => {
      if (quality === 'lossless') return { url: null }
      const br = quality === 'high' ? '320' : '128'
      const { data } = await axios.get(`https://api.xunhuisi.store/API/QQMusic/Song.php`, {
        params: { mid: id, type: 'json', br },
        headers, timeout: 6000
      })
      // 实测响应字段为 music_url / title / singer / lyric / cover；
      // 旧代码误读 url / songName / artistName / lrc，导致该线路一直被判失败
      return {
        url: firstPlayableUrl(data?.music_url, data?.data?.music_url, data?.url),
        lyric: data?.lyric || data?.lrc || data?.data?.lyric,
        name: data?.title || data?.songName || data?.name,
        artist: data?.singer || data?.artistName || data?.author,
        cover: data?.cover || data?.pic || data?.data?.cover
      }
    }
  },
  // tang（music_open_api）：只带 mid 即可返回多档播放直链 + 歌词 + 封面，
  // 对付费歌曲也能解析；近期响应变慢偶发超时，故排在 xunhuisi 之后
  {
    name: 'tang-mid',
    fetch: async (id, quality) => {
      const { data } = await axios.get(`https://tang.api.s01s.cn/music_open_api.php`, {
        params: { mid: id, type: 'json' },
        headers, timeout: 6000
      })
      // 响应校验：必须带 song_mid 才是有效详情，否则视为失败走下一个 API
      if (!data || typeof data !== 'object' || !data.song_mid) return { url: null }
      return {
        url: firstPlayableUrl(pickFlatPlayUrl(data, quality), data.music_url, data.url),
        lyric: data.song_lyric || data.lyric,
        name: data.song_title || data.song_name,
        artist: data.singer_name,
        cover: data.album_pic || data.singer_pic
      }
    }
  },
  // vkeys：quality 必须是整数码率（128/320/flac），传 "320k" 会被接口拒绝
  // （实测报错 Input quality must be of type int），旧写法因此永远拿不到地址
  {
    name: 'vkeys',
    fetch: async (id, quality) => {
      const brMap = { standard: '128', high: '320', lossless: 'flac' }
      const { data } = await axios.get(`https://api.vkeys.cn/music/tencent/song/link`, {
        params: { mid: id, quality: brMap[quality] || '128' },
        headers, timeout: 5000
      })
      return { url: firstPlayableUrl(data?.data?.url, data?.url, data?.data?.music_url, data?.data?.link) }
    }
  },
  // hk0：响应在顶层与 data 两层同构，且可能带 song_play_url 系列扁平字段；
  // 合并两层后用统一取址逻辑，避免因字段命名差异漏掉有效地址
  {
    name: 'hk0',
    fetch: async (id, quality) => {
      const { data } = await axios.get(`https://api.hk0.cc/api/qqmusic`, {
        params: { mid: id },
        headers, timeout: 5000
      })
      const d = (data?.data && typeof data.data === 'object') ? { ...data, ...data.data } : (data || {})
      return {
        url: firstPlayableUrl(pickFlatPlayUrl(d, quality), d.music_url, d.url, d.song_play_url),
        name: d.song_title || d.song_name || d.title,
        artist: d.singer_name || d.singer,
        cover: d.album_pic || d.cover
      }
    }
  },

  // ==================== 备用线路（实测已失效，保留便于后续换 key / 恢复） ====================
  // 统一 3 秒超时：串行兜底时避免每条都空等 5 秒拖慢首播

  // xingmian-qq：支持歌词和封面，需要忽略 SSL 证书验证（实测 404）
  {
    name: 'xingmian-qq',
    fetch: async (id, quality) => {
      const qMap = { standard: '低音质', high: '高音质', lossless: '无损' }
      const { data } = await axios.get(`https://api.xingmian.bbroot.com/API/qqmusicparse.php`, {
        params: { id, quality: qMap[quality] || '无损' },
        headers, timeout: 3000, httpsAgent: new https.Agent({ rejectUnauthorized: false })
      })
      return { url: firstPlayableUrl(data?.data?.url, data?.url), lyric: data?.data?.lyric, name: data?.data?.name, artist: data?.data?.author, cover: data?.data?.pic }
    }
  },
  // 317ak：br 参数控制音质（实测 403）
  {
    name: '317ak',
    fetch: async (id, quality) => {
      const brMap = { standard: '5', high: '8', lossless: '10' }
      const { data } = await axios.get(`https://api.317ak.com/api/yinyue/qqyinyue`, {
        params: { i: id, br: brMap[quality] || '10', type: 'json', lrc: 1 },
        headers, timeout: 3000
      })
      return { url: firstPlayableUrl(data?.url, data?.music_url), lyric: data?.lyric, name: data?.songName, artist: data?.artistName, cover: data?.cover }
    }
  },
  // lxmusic：需要特殊 User-Agent 和 X-Request-Key 头（实测 503）
  {
    name: 'lxmusic',
    fetch: async (id, quality) => {
      const { data } = await axios.get(`https://lxmusicapi.onrender.com/url/tx/${id}/${QQ_QUALITY_MAP[quality] || 'flac'}`, {
        headers: { 'User-Agent': 'lx-music-request/2.6.0', 'X-Request-Key': 'share-v3' },
        timeout: 3000
      })
      if (data?.msg?.includes('无法获取')) return { url: null }
      return { url: firstPlayableUrl(data?.url, data?.data?.url) }
    }
  },
  // xcvts-qq：支持歌词和封面（实测接口已下架）
  {
    name: 'xcvts-qq',
    fetch: async (id, quality) => {
      const qMap = { standard: '普通', high: 'HQ高品质', lossless: 'SQ无损' }
      const { data } = await axios.get(`https://api.xcvts.cn/api/music/qq`, {
        params: { mid: id, type: qMap[quality] || 'SQ无损' },
        headers, timeout: 3000
      })
      return { url: firstPlayableUrl(data?.data?.music, data?.music, data?.url), lyric: data?.data?.lyric, name: data?.data?.title, artist: data?.data?.singer, cover: data?.data?.cover }
    }
  },
  // gdstudio-qq：固定 br=999 获取最高音质（实测 source=qq 已不支持）
  {
    name: 'gdstudio-qq',
    fetch: async (id, quality) => {
      const { data } = await axios.get(`https://music-api.gdstudio.xyz/api.php`, {
        params: { types: 'url', id, source: 'qq', br: 999 },
        headers, timeout: 3000
      })
      return { url: firstPlayableUrl(data?.url, data?.data?.url) }
    }
  },
  // xianyuw：VIP 级，需要有效 apiKey（实测 key=hutao 返回 401）
  {
    name: 'xianyuw',
    fetch: async (id, quality) => {
      const qMap = { standard: 'standard', high: 'exhigh', lossless: 'lossless' }
      const { data } = await axios.get(`https://apii.xianyuw.cn/api/v1/qq-music-search`, {
        params: { id, key: 'hutao', no_url: 0, br: qMap[quality] || 'exhigh' },
        headers, timeout: 3000
      })
      return { url: firstPlayableUrl(data?.data?.url, data?.data?.music, data?.url) }
    }
  },
  // nki：VIP 级，支持歌词（实测 apikey=hutao 返回 403）
  {
    name: 'nki',
    fetch: async (id, quality) => {
      const { data } = await axios.get(`https://api.nki.pw/API/music_open_api.php`, {
        params: { mid: id, apikey: 'hutao' },
        headers, timeout: 3000
      })
      return { url: firstPlayableUrl(data?.data?.url, data?.url, data?.music_url), lyric: data?.data?.lyric, name: data?.data?.title, artist: data?.data?.singer, cover: data?.data?.cover }
    }
  },
  // cyapi：VIP 账号级，支持无损（实测 apikey=hutao 返回 403）
  {
    name: 'cyapi',
    fetch: async (id, quality) => {
      const qMap = { standard: '128', high: '320', lossless: 'lossless' }
      const { data } = await axios.get(`https://cyapi.top/API/qq_music.php`, {
        params: { apikey: 'hutao', type: 'json', mid: id, quality: qMap[quality] || 'lossless' },
        headers, timeout: 3000
      })
      return { url: firstPlayableUrl(data?.url, data?.music_url, data?.data?.url), lyric: data?.lyric, name: data?.songName, artist: data?.artistName, cover: data?.cover }
    }
  }
]

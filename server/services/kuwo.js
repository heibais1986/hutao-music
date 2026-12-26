import axios from 'axios'
import vm from 'node:vm'
import { kuwoThirdPartyApis } from './hutao-kuwo.js'
import { fetchWithFallback } from './thirdPartyApis.js'

// 酷我音乐 API 配置
const headers = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Referer': 'https://www.kuwo.cn/',
  'csrf': '',
  'Cookie': 'kw_token='
}

// 搜索接口对空的 csrf / kw_token Cookie 敏感，偶发返回 418；
// 榜单接口仍用上面的完整头，故搜索单独使用干净请求头
const searchHeaders = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
  'Referer': 'https://www.kuwo.cn/'
}

// 酷我音乐排行榜配置（sourceid 来自 m.kuwo.cn 榜单页，榜单名与官网一致）
// 数据接口 m.kuwo.cn/newh5app/wapi/api/www/bang/bang/musicList 无需 CSRF，
// 用 sourceid（而非榜单 id）即可拉取，绕过 www.kuwo.cn 的 kw_token 限制
const CHART_CONFIGS = [
  { id: '16', name: '酷我热歌榜' },
  { id: '93', name: '酷我飙升榜' },
  { id: '17', name: '酷我新歌榜' },
  { id: '26', name: '经典怀旧榜' },
  { id: '64', name: '影视金曲榜' },
  { id: '278', name: '古风音乐榜' }
]

// 回退榜单配置：真实接口被风控（code=-1）时，用搜索热门关键词模拟，保证榜单始终有数据
const FALLBACK_CHARTS = [
  { id: '16', name: '酷我热歌榜', keywords: ['周杰伦', '林俊杰', '陈奕迅', '邓紫棋', '薛之谦', '毛不易', '华晨宇', '李荣浩', '张学友', '刘德华'] },
  { id: '93', name: '酷我飙升榜', keywords: ['飙升', '热门飙升', '抖音飙升', '热歌飙升', '飙升榜'] },
  { id: '17', name: '酷我新歌榜', keywords: ['新歌', '热门新歌', '最新歌曲', '2026新歌', '抖音热歌'] },
  { id: '26', name: '经典怀旧榜', keywords: ['经典老歌', '怀旧', '粤语经典', '90年代', '80年代'] },
  { id: '64', name: '影视金曲榜', keywords: ['影视金曲', '电视剧原声', '片尾曲'] },
  { id: '278', name: '古风音乐榜', keywords: ['古风', '中国风', '国风音乐'] }
]

// 榜单歌曲接口 headers（m.kuwo.cn 域名需移动端 UA，PC UA 会被拒绝返回 code=-1）
const chartHeaders = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 11; SM-G9910) AppleWebKit/537.36 Mobile Safari/537.36',
  'Referer': 'https://m.kuwo.cn/newh5app/ranklist',
  'Accept': 'application/json, text/plain, */*'
}

// 榜单接口单页条数上限：实测 rn>=40 会被风控（HTTP 200 但 code=-1），rn<=30 稳定可用
const CHART_PAGE_SIZE = 30
// 单个榜单最多取 50 首（两页 30 条合并去重后截断）
const CHART_MAX_SONGS = 50
// 榜单接口对同一 IP 有 QPS 限流，请求之间留间隔避免触发风控
const sleep = ms => new Promise(r => setTimeout(r, ms))

// 拉取榜单单页歌曲；接口被风控时仍返回 200，只有 code=-1，这里打印出来便于定位
// （原来静默返回 null，日志里只看得到「real charts only got 0/6」，查不出原因）
async function fetchChartPage(sourceid, pn) {
  const { data } = await axios.get('https://m.kuwo.cn/newh5app/wapi/api/www/bang/bang/musicList', {
    params: { bangId: sourceid, pn, rn: CHART_PAGE_SIZE },
    headers: chartHeaders,
    timeout: 10000
  })
  if (data?.code !== 200 || !Array.isArray(data?.data?.musicList)) {
    console.warn(`Kuwo chart sourceid=${sourceid} pn=${pn} rejected: code=${data?.code}`)
    return null
  }
  return data.data.musicList
}

// 把接口原始条目映射成 App 统一的歌曲结构
function mapChartSongs(list) {
  return list.map(item => ({
    id: `kuwo_${item.rid}`,
    platformId: String(item.rid || ''),
    title: item.name || '未知歌曲',
    artist: (item.artist || '未知').replace(/&/g, '/'),
    artistId: '',
    album: item.album || '',
    cover: item.pic || item.albumpic || '',
    duration: formatDuration(Number(item.duration) || 0),
    durationMs: (Number(item.duration) || 0) * 1000,
    platform: '酷我音乐',
    audioUrl: '',
    sourceUrl: '',
    // 与搜索结果统一按 paytype 判定 VIP，缺失字段时视为免费，避免误标
    vip: Number(item.payInfo?.paytype ?? 0) !== 0
  }))
}

// 拉取单个榜单歌曲列表：分页可用（实测 pn=2/3 返回不同歌曲），两页凑满 50 首
async function fetchChart(sourceid) {
  const first = await fetchChartPage(sourceid, 1)
  if (!first?.length) return null
  const songs = mapChartSongs(first)
  // 第二页只用于凑数，失败不影响第一页已拿到的数据
  await sleep(1000)
  const second = await fetchChartPage(sourceid, 2).catch(() => null)
  if (second?.length) songs.push(...mapChartSongs(second))
  // 分页偶发重复，按 platformId 去重后截断到 50 首
  const seen = new Set()
  return songs.filter(s => {
    if (seen.has(s.platformId)) return false
    seen.add(s.platformId)
    return true
  }).slice(0, CHART_MAX_SONGS)
}

// 酷我音乐搜索 API
export async function searchSongs(keyword, limit = 50) {
  try {
    // 必须用 https：酷我已把 http 搜索地址 301 到 https，而 App 原生 HTTP（HttpURLConnection）
    // 不跨协议跟随重定向，会直接拿到 301 并报「Request failed with status code 301」
    const { data } = await axios.get('https://www.kuwo.cn/search/searchMusicBykeyWord', {
      params: {
        vipver: '1', client: 'kt', ft: 'music', cluster: '0', strategy: '2012',
        encoding: 'utf8', rformat: 'json', mobi: '1', issubtitle: '1',
        show_copyright_off: '1', pn: '0', rn: String(limit), all: keyword
      },
      headers: searchHeaders,
      timeout: 8000
    })
    if (!data?.abslist?.length) return []
    return data.abslist.slice(0, limit).map(item => ({
      id: `kuwo_${String(item.MUSICRID || '').replace('MUSIC_', '')}`,
      platformId: String(item.MUSICRID || '').replace('MUSIC_', ''),
      title: item.SONGNAME || '未知歌曲',
      artist: (item.ARTIST || '未知').replace(/&/g, '/'),
      artistId: '',
      album: item.ALBUM || '',
      cover: item.hts_MVPIC || item.albumpic || '',
      duration: formatDuration(Number(item.DURATION) || 0),
      durationMs: (Number(item.DURATION) || 0) * 1000,
      platform: '酷我音乐',
      audioUrl: '',
      sourceUrl: '',
      // 实测 2026-11-30：搜索结果里周杰伦歌曲 payInfo.paytype=3（VIP），
      // 旧代码硬编码 vip:false 导致 VIP 标记永远不显示；缺失 payInfo 视为免费
      vip: Number(item.payInfo?.paytype ?? 0) !== 0
    }))
  } catch (e) {
    console.error('Kuwo search error:', e.message)
    return []
  }
}

// 获取酷我音乐排行榜（官方榜单接口，真实数据）
// 接口对同一 IP 有 QPS 限流（返回 code=-1），串行 + 间隔拉取；
// 成功结果长缓存 6 小时减少请求，全部失败时回退搜索模拟榜单保证有数据
const LONG_TTL = 6 * 3600_000
let longCache = { time: 0, data: null }

export async function getToplist() {
  if (Date.now() - longCache.time < LONG_TTL && longCache.data) return longCache.data

  const realCharts = []
  const failedNames = []
  for (const chart of CHART_CONFIGS) {
    try {
      const songs = await fetchChart(chart.id)
      if (songs?.length) realCharts.push({ name: chart.name, cover: songs[0]?.cover || '', songs })
      else failedNames.push(chart.name)
    } catch (e) {
      console.error(`Kuwo chart ${chart.name} error:`, e.message)
      failedNames.push(chart.name)
    }
    await sleep(3000)
  }

  if (!failedNames.length) {
    // 全部榜单成功，长缓存避免频繁请求触发风控
    longCache = { time: Date.now(), data: realCharts }
    return realCharts
  }

  // 部分失败：保留已成功的真实榜单，只给缺失的榜单用搜索模拟兜底
  // （原来只要有一个榜单失败就整批换成模拟榜，真实数据被白白丢掉）
  console.warn(`Kuwo real charts only got ${realCharts.length}/${CHART_CONFIGS.length}, filling [${failedNames.join('、')}] with simulated charts`)
  const simulated = await getSimulatedCharts(failedNames)
  const merged = [...realCharts]
  for (const name of failedNames) {
    const sim = simulated?.find(c => c.name === name)
    if (sim) merged.push(sim)
  }
  // 按配置顺序输出，避免真实榜与模拟榜混排导致榜单顺序乱跳
  const order = CHART_CONFIGS.map(c => c.name)
  merged.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
  return merged.length ? merged : null
}

// 搜索热门关键词模拟榜单（真实接口被风控时的兜底）
// onlyNames：只模拟这些榜单名（用于补齐真实接口失败的榜单），不传则全部模拟
async function getSimulatedCharts(onlyNames) {
  const result = []
  const targets = onlyNames ? FALLBACK_CHARTS.filter(c => onlyNames.includes(c.name)) : FALLBACK_CHARTS
  for (const chart of targets) {
    try {
      const allSongs = []
      const seen = new Set()
      const searchResults = await Promise.allSettled(chart.keywords.map(kw => searchSongs(kw, 5)))
      for (const r of searchResults) {
        if (r.status === 'fulfilled') {
          for (const song of r.value) {
            if (!seen.has(song.platformId)) {
              seen.add(song.platformId)
              allSongs.push(song)
            }
          }
        }
      }
      if (allSongs.length) {
        result.push({ name: chart.name, cover: allSongs[0]?.cover || '', songs: allSongs.slice(0, 50) })
      }
    } catch (e) {
      console.error(`Kuwo simulated chart ${chart.name} error:`, e.message)
    }
  }
  return result.length ? result : null
}

// 获取酷我音乐歌词：m.kuwo.cn/newh5app/play_detail/{rid} SSR 页面内嵌 __NUXT__ 歌词数组
export async function getLyrics(id) {
  const rid = String(id || '').replace('MUSIC_', '').replace(/^kuwo_/, '')
  if (!rid) return null
  try {
    const url = `https://m.kuwo.cn/newh5app/play_detail/${rid}`
    const resp = await fetch(url, { headers: chartHeaders })
    if (!resp.ok) return null
    const html = await resp.text()
    const i = html.indexOf('__NUXT__=')
    if (i < 0) return null
    const j = html.indexOf(';', i)
    const sandbox = {}
    vm.createContext(sandbox)
    let data
    try {
      data = vm.runInContext(`(${html.slice(i + '__NUXT__='.length, j)})`, sandbox)
    } catch {
      return null
    }
    const lrc = data?.data?.[0]?.lrc
    if (!Array.isArray(lrc) || !lrc.length) return null
    const lyrics = lrc.map(x => {
      const t = parseFloat(x.time) || 0
      const m = Math.floor(t / 60)
      const s = Math.floor(t % 60)
      const ms = Math.round((t - Math.floor(t)) * 100)
      return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}]${x.lineLyric}`
    }).join('\n')
    return { lyrics, transLyrics: '' }
  } catch (e) {
    console.error('Kuwo lyrics error:', e.message)
    return null
  }
}

// 格式化时长：秒 -> M:SS
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return '0:00'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export default { searchSongs, getToplist, getLyrics }

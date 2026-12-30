// 胡桃音悦 Cloudflare Workers 入口
// 与 Node 版 server/index.js + server/routes/*.js 功能对等：
// - /api/health|charts|search|song/* 业务接口（复用 ../server/services 全部解析逻辑）
// - /api/proxy/image|audio 防盗链代理（Workers 下直接流式透传 Response.body，比 Node 版更简单）
// - /api/version + /downloads/* APK 版本检查与下载（磁盘目录 → R2 对象存储）
// - /api/recognize 听歌识曲（Workers AI 的 Whisper 转歌词后搜索，D1 记每日次数）
// - SPA 托管由 wrangler.jsonc 的 assets 配置完成（未匹配资源自动回退 index.html），无需代码
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import accessLogger from './access-log.js'
// 路由层个别地方也直接用垫片 axios（写法与 Node 版路由保持一致）
import axios from './shims/axios.js'
// 复用 Node 版 services：axios/https 已通过 wrangler alias 指向垫片，代码零改动
import * as netease from '../../server/services/netease.js'
import * as qqmusic from '../../server/services/qqmusic.js'
import * as bilibili from '../../server/services/bilibili.js'
import * as douyin from '../../server/services/douyin.js'
import * as qishui from '../../server/services/qishui.js'
import * as migu from '../../server/services/migu.js'
import * as kuwo from '../../server/services/kuwo.js'
import * as kugou from '../../server/services/kugou.js'
import { neteaseThirdPartyApis } from '../../server/services/hutao-netease.js'
import { qqThirdPartyApis } from '../../server/services/hutao-qq.js'
import { kuwoThirdPartyApis } from '../../server/services/hutao-kuwo.js'
import { kugouThirdPartyApis } from '../../server/services/hutao-kugou.js'
import { fetchWithFallback } from '../../server/services/thirdPartyApis.js'
import { searchWithThirdParty } from '../../server/services/hutao-search.js'
// lx 音源：社区维护的轻量音源脚本存入 D1，播放地址解析时在 Worker 内执行获取直链。
// 脚本版本固定（shared/lx-source-pin.js），不再定时自动跟随上游更新
import { resolveViaLxSource, getLxSourceStatus, getLxSourceScript, updateLxSource } from './lxSource.js'
// 跨平台同曲换源：复用 Node 版 services，Worker 端 axios 垫片已由 wrangler alias 提供
import { resolveViaSongBridge, BRIDGE_PLATFORMS } from '../../server/services/songBridge.js'
// 账号体系与云端收藏：D1 存储，路由契约与 Node 版 server/routes/account.js 一致
import { registerAccountRoutes } from './account.js'
// 收藏歌曲的云端音频副本：D1 元数据 + R2 对象，播放/下载不再依赖会失效的第三方直链
import { registerAudioRoutes } from './audio.js'
// 听歌识曲：Workers AI 的 Whisper 把歌声转成歌词后再搜索，D1 记录每日次数做总量限制
import { registerRecognizeRoutes } from './recognize.js'
// 代理收紧：域名白名单 + SSRF 校验 + 超时/体积/类型限制（与 Node 版共用）
import { fetchProxyTarget, allowedProxyContentType, parseExtraHosts, PROXY_IMAGE_MAX_BYTES, PROXY_AUDIO_MAX_BYTES } from '../../shared/proxy-core.js'
// 固定版音源脚本的地址与哈希校验（下发 App 前必须验哈希）
import { LX_PIN_URL, isPinnedLxScript } from '../../shared/lx-source-pin.js'

const app = new Hono()

// 与 Node 版 app.use(cors()) 等价：全开放跨域（APK WebView 跨源访问需要）
app.use('*', cors())

// 健康检查不需要计入访问日志，先于日志中间件注册
app.get('/api/health', (c) => c.json({ status: 'ok', time: new Date().toISOString() }))

// 访问日志：只挂 /api/*（静态资源由平台层直接返回，本就不经过 Worker）
app.use('/api/*', accessLogger())

// 账号注册/登录与云端收藏同步（D1）
registerAccountRoutes(app)
// 收藏音频固化与读取（D1 + R2）：注册在业务路由之前，/api/audio/status 先于 /api/audio/:key
registerAudioRoutes(app)
// 听歌识曲（Workers AI + D1 每日计数）
registerRecognizeRoutes(app)

// ==================== 排行榜 ====================
const chartServices = {
  '网易云音乐': netease,
  'QQ音乐': qqmusic,
  'B站': bilibili,
  '抖音': douyin,
  '汽水音乐': qishui,
  '咪咕音乐': migu,
  '酷我音乐': kuwo,
  '酷狗音乐': kugou
}

// 内存缓存：排行榜数据5分钟内不重复请求（isolate 存活期内有效，命中即省上游调用）
const chartCache = new Map()
const CHART_CACHE_TTL = 300_000

function getCached(key) {
  const entry = chartCache.get(key)
  if (entry && Date.now() - entry.time < CHART_CACHE_TTL) return entry.data
  return null
}
function setCached(key, data) { chartCache.set(key, { data, time: Date.now() }) }

app.get('/api/charts', async (c) => {
  const platform = c.req.query('platform')
  if (!platform || !chartServices[platform]) {
    return c.json({ code: 400, message: 'Invalid platform', platforms: Object.keys(chartServices) })
  }
  const page = Number(c.req.query('page')) || 1

  // 缓存 key 带上页码：只有第一页才做缓存（首页展示），翻页加载更多不阻塞
  const cached = page === 1 ? getCached(platform) : null
  if (cached) return c.json({ code: 200, data: cached })

  try {
    const result = await chartServices[platform].getToplist(page)
    if (result) {
      if (page === 1) setCached(platform, result)
      return c.json({ code: 200, data: result })
    }
    return c.json({ code: 200, data: null, message: `${platform} toplist fetch failed, using fallback` })
  } catch (e) {
    return c.json({ code: 200, data: null, message: e.message })
  }
})

// ==================== 搜索 ====================
// 各平台搜索服务映射：search = 歌曲搜索，artist = 歌手搜索（部分平台没有，走兜底）
const serviceMap = {
  '网易云音乐': { search: netease.searchSongs, artist: netease.searchArtists },
  'QQ音乐': { search: qqmusic.searchSongs, artist: qqmusic.searchArtists },
  'B站': { search: bilibili.search, artist: bilibili.searchArtists },
  '抖音': { search: douyin.searchSongs, artist: douyin.searchArtists },
  '咪咕音乐': { search: migu.searchSongs, artist: migu.searchArtists },
  '酷我音乐': { search: kuwo.searchSongs, artist: null },
  '酷狗音乐': { search: kugou.searchSongs, artist: null }
}

// 胡桃搜 - 第三方 API 搜索
app.get('/api/search/thirdparty', async (c) => {
  const keyword = c.req.query('keyword')
  if (!keyword) return c.json({ code: 400, message: 'keyword required' })
  try {
    const songs = await searchWithThirdParty(keyword, c.req.query('platform'))
    return c.json({ code: 200, data: { songs } })
  } catch (e) {
    return c.json({ code: 500, message: e.message }, 500)
  }
})

// 酷我官方搜索接口不稳定：6 秒超时或无结果时，自动兜底第三方搜索（胡桃搜逻辑）
async function searchKuwoWithFallback(keyword) {
  try {
    const songs = await Promise.race([
      kuwo.searchSongs(keyword),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000))
    ])
    if (songs && songs.length) return songs
  } catch {
    // 官方搜索超时/异常，走第三方兜底
  }
  console.warn(`Kuwo official search timeout/empty for "${keyword}", fallback to third-party`)
  return searchWithThirdParty(keyword, '酷我音乐')
}

app.get('/api/search', async (c) => {
  const keyword = c.req.query('keyword')
  const type = c.req.query('type')
  const platform = c.req.query('platform')
  const scope = c.req.query('scope')
  if (!keyword) return c.json({ code: 400, message: 'keyword required' })

  try {
    const results = {}

    if (type === 'artist' || !type) {
      if (platform && serviceMap[platform]) {
        // 指定平台：只搜索该平台的歌手
        const artists = await (serviceMap[platform].artist?.(keyword) || Promise.resolve([])).catch(() => [])
        results.artists = artists
      } else {
        // 未指定平台：搜索所有支持歌手搜索的平台
        const allArtists = await Promise.allSettled(
          Object.entries(serviceMap)
            .filter(([, v]) => v.artist)
            .map(([, v]) => v.artist(keyword))
        )
        results.artists = allArtists.flatMap(r => r.status === 'fulfilled' ? r.value : [])
      }
    }

    if (type === 'song' || !type) {
      if (platform && serviceMap[platform]) {
        if (platform === 'B站') {
          // B站支持分页（每页50）+ 全站/分区 scope，返回 hasMore 供前端"加载更多"
          const result = await bilibili.search(keyword, scope, Number(c.req.query('page')) || 1)
          results.songs = result.songs
          results.hasMore = result.hasMore
        } else if (platform === '酷我音乐') {
          // 酷我：官方搜索 6s 超时/无结果时自动兜底第三方搜索
          results.songs = await searchKuwoWithFallback(keyword)
        } else if (platform === '酷狗音乐') {
          // 酷狗搜索支持分页（每批50首）
          const pageNum = Number(c.req.query('page')) || 1
          results.songs = await serviceMap[platform].search(keyword, 50, pageNum).catch(() => [])
          results.hasMore = results.songs.hasMore
        } else {
          results.songs = await serviceMap[platform].search(keyword, scope).catch(() => [])
        }
      } else {
        const allResults = await Promise.allSettled([
          netease.searchSongs(keyword),
          qqmusic.searchSongs(keyword),
          bilibili.search(keyword),
          douyin.searchSongs(keyword),
          migu.searchSongs(keyword)
        ])
        results.songs = allResults.flatMap(r => r.status === 'fulfilled' ? r.value : [])
      }
    }

    return c.json({ code: 200, data: results })
  } catch (e) {
    return c.json({ code: 500, message: e.message }, 500)
  }
})

// ==================== 单曲电台 ====================
// 以一首歌为种子返回一批相似歌曲，逻辑与 Node 版 server/routes/similar.js 一致。
// 接口特性：simiSong 一次最多给 5 首且 offset 参数无效（翻页拿到的还是同一批），
// 所以电台靠「种子漂移」续播：前端把这一批里的歌当下一轮种子再来一次。
app.get('/api/similar', async (c) => {
  const platform = c.req.query('platform')
  const songId = c.req.query('songId')
  const title = c.req.query('title')
  const artist = c.req.query('artist')

  try {
    let seed = null
    if (platform === '网易云音乐' && songId) {
      // 本身就是网易云的歌，直接用它当种子
      seed = { id: String(songId), title: title || '', artist: artist || '' }
    } else {
      // 其它平台：先在网易云搜出对应的那首作为种子
      const found = await netease.resolveSeedSong(title, artist)
      if (!found) return c.json({ code: 200, data: { songs: [], seed: null, source: 'none' } })
      seed = { id: found.platformId, title: found.title, artist: found.artist }
    }

    // 第一优先：网易云的相似歌曲（最多 5 首）
    let songs = await netease.getSimilarSongs(seed.id)
    let source = 'simi'

    // 兜底：有些歌拿不到相似推荐，改用「同歌手的其他歌曲」顶上，保证电台不会整条断掉
    if (!songs.length && seed.artist) {
      const artistResult = await netease.getArtistSongs('', seed.artist, 1, 4000)
      songs = (artistResult?.songs || [])
        .filter(s => s.platformId !== seed.id && s.title !== seed.title)
        .slice(0, 10)
      source = songs.length ? 'artist' : 'none'
    } else if (!songs.length) {
      source = 'none'
    }

    const reason = source === 'artist'
      ? `同歌手《${seed.artist}》的其他歌曲`
      : `与《${seed.title || seed.artist}》相似`
    return c.json({ code: 200, data: { songs: songs.map(s => ({ ...s, reason })), seed, source } })
  } catch (e) {
    return c.json({ code: 500, message: e.message }, 500)
  }
})

// ==================== 歌曲 ====================
// 清洗歌词文本里的 HTML 实体（如 &nbsp; &amp; &lt; &#39;），避免原样显示
function sanitizeLyricsText(text) {
  if (!text) return text
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
}

app.get('/api/song/url', async (c) => {
  // 注意：不能写 const q_ = c.req.query 再调用——方法被剥离后 this 会丢失；
  // 用箭头函数包一层保住上下文
  const q_ = (name) => c.req.query(name)
  const { platform, id, bvid, cid, mid, mediaMid, musicId, contentId, copyrightId, quality, detect, source,
    title, artist, album, durationMs } = {
    platform: q_('platform'), id: q_('id'), bvid: q_('bvid'), cid: q_('cid'),
    mid: q_('mid'), mediaMid: q_('mediaMid'), musicId: q_('musicId'),
    contentId: q_('contentId'), copyrightId: q_('copyrightId'),
    quality: q_('quality'), detect: q_('detect'), source: q_('source'),
    // 歌曲元信息：供 lx 音源同曲换源匹配与占位音频校验，与 Node 版路由一致
    title: q_('title'), artist: q_('artist'), album: q_('album'), durationMs: q_('durationMs')
  }
  if (!platform || !id) return c.json({ code: 400, message: 'platform and id required' })

  try {
    let url = null
    // quality: standard/high/lossless；高音质/无损获取失败时回退标准音质
    const q = ['standard', 'high', 'lossless'].includes(quality) ? quality : 'standard'
    // detect=1 时探测该歌曲实际可用的音质档位，供前端动态显示音质菜单
    let availableQualities = null

    // 第三方搜索的歌曲：直接使用第三方 API
    if (source === 'thirdparty') {
      const thirdPartyApis = platform === 'QQ音乐' ? qqThirdPartyApis : platform === '酷我音乐' ? kuwoThirdPartyApis : neteaseThirdPartyApis
      if (detect === '1') {
        // 探测第三方 API 支持的音质
        availableQualities = []
        const probes = [
          { q: 'lossless', quality: 'lossless' },
          { q: 'high', quality: 'high' },
          { q: 'standard', quality: 'standard' }
        ]
        for (const p of probes) {
          try {
            const result = await Promise.race([
              fetchWithFallback(thirdPartyApis, id, p.quality),
              new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
            ])
            if (result?.url) availableQualities.push(p.q)
          } catch {}
        }
        if (!availableQualities.length) availableQualities = ['standard']
      }
      // 获取播放地址
      const result = await fetchWithFallback(thirdPartyApis, id, q)
      url = result?.url || null
      if (!url && q !== 'standard') {
        const fallback = await fetchWithFallback(thirdPartyApis, id, 'standard')
        url = fallback?.url || null
      }
    } else {
      // 官方搜索的歌曲：使用官方 API
      switch (platform) {
        case '网易云音乐':
          if (detect === '1') availableQualities = await netease.detectQualities(id)
          url = await netease.getSongUrl(id, q)
          if (!url && q !== 'standard') url = await netease.getSongUrl(id, 'standard')
          break
        case 'QQ音乐':
          if (detect === '1') availableQualities = await qqmusic.detectQualities(mid || id, mediaMid)
          url = await qqmusic.getSongUrl(mid || id, mediaMid, q)
          if (!url && q !== 'standard') url = await qqmusic.getSongUrl(mid || id, mediaMid, 'standard')
          // 官方 QQ 解析对 VIP 歌曲拿不到直链（需登录），回退第三方解析链
          //（tang 对付费歌曲也能解析、vkeys 返回带 vkey 的官方 CDN 直链等 12 条线路，逐条降级到标准音质）
          if (!url) {
            for (const sessionQ of [...new Set([q, 'standard'])]) {
              try {
                const r = await fetchWithFallback(qqThirdPartyApis, mid || id, sessionQ)
                url = r?.url || null
              } catch { /* 单音质失败继续降档 */ }
              if (url) break
            }
          }
          break
        case 'B站':
          // 音频馆歌曲走 auid；搜索到的音乐视频按 bvid 取真实的视频音频流
          if (q_('auid')) url = await bilibili.getSongUrl(q_('auid'))
          if (!url && bvid) url = await bilibili.getVideoUrl(bvid)
          break
        case '抖音':
        case '汽水音乐':
          url = q_('sourceUrl') || null
          break
        case '咪咕音乐':
          if (detect === '1') availableQualities = await migu.detectQualities(contentId || id, copyrightId)
          url = await migu.getSongUrl(contentId || id, copyrightId, q)
          if (!url && q !== 'standard') url = await migu.getSongUrl(contentId || id, copyrightId, 'standard')
          break
        case '酷我音乐': {
          // 酷我音乐官方播放 API 需要加密，暂时使用第三方 API
          const kuwoResult = await fetchWithFallback(kuwoThirdPartyApis, id, q)
          url = kuwoResult?.url || null
          if (!url && q !== 'standard') {
            const fallback = await fetchWithFallback(kuwoThirdPartyApis, id, 'standard')
            url = fallback?.url || null
          }
          break
        }
        case '酷狗音乐': {
          // 酷狗官方播放接口无需签名：免费歌曲返回直链，付费歌曲 url 为空。
          // 官方取不到时依次回退第三方 API 解析 VIP 歌曲播放地址；音质档位逐级降档
          url = await kugou.getSongUrl(id)
          if (!url) {
            for (const sessionQ of [...new Set([q, 'standard'])]) {
              const kugouResult = await fetchWithFallback(kugouThirdPartyApis, id, sessionQ)
              url = kugouResult?.url || null
              if (url) break
            }
            // 第三方 API 解析出的播放地址或为 http CDN（https 页面混合内容被拦）、
            // 或为证书不匹配的 https 中转站，浏览器直连均不可靠，统一走服务端音频代理
            if (url) {
              url = `/api/proxy/audio?url=${encodeURIComponent(url)}`
            }
          }
          break
        }
      }
    }
    // 官方与第三方解析都拿不到直链时，回退 lx 音源（pdone/lx-music-source
    // 社区维护脚本的固定版，哈希校验后在 Worker 内执行；覆盖
    // QQ/网易/酷狗/酷我四平台，含多线路并发与音频头校验）。
    // 咪咕/B站/抖音不在 lx 音源覆盖范围内，维持原有解析路径。
    if (!url && ['QQ音乐', '网易云音乐', '酷狗音乐', '酷我音乐'].includes(platform)) {
      try {
        const lxUrl = await resolveViaLxSource(c.env, {
          platform,
          id,
          mid: mid || id,
          mediaMid,
          copyrightId,
          contentId,
          // Worker 版 lx 音源用 name/singer/intervalMs 接收歌曲元信息
          name: title,
          singer: artist,
          album,
          intervalMs: Number(durationMs) || 0,
          quality: q
        })
        if (lxUrl) url = lxUrl
      } catch { /* lx 音源解析失败继续走后续兜底 */ }
    }
    // 酷狗 / 咪咕 / 网易云 VIP 的最后兜底：用歌名 + 歌手在 QQ / 网易云 / 酷我找同曲原版直链
    //（严格匹配，见 server/services/songBridge.js），与 Express / App 直连层行为一致。
    // 网易云 VIP 歌匿名取不到直链（官方接口需登录、第三方线路随时会挂），
    // 单曲电台连播时最容易撞上「无法获取」，用别的平台的同曲原版顶上，保证连播不断流。
    if (!url && BRIDGE_PLATFORMS.includes(platform) && title) {
      try {
        const bridgeUrl = await resolveViaSongBridge({ platform, title, artist, durationMs })
        if (bridgeUrl) url = bridgeUrl
      } catch { /* 桥接失败保持 url 为 null */ }
    }
    // url 始终返回 /api/proxy/audio 同源代理地址：旧版 App 与无 CORS 的域名继续走它，行为不变。
    // 1.0.8 新增 directUrl：https 的 CDN 直链单独返回，新版前端优先直连——
    // 音频字节不再穿透 Cloudflare（实测代理 ~17KB/s vs 直连 ~6MB/s），直连失败时前端自动回退代理。
    // http 直链（https 页面混合内容被拦）与已代理的相对路径不生成 directUrl
    let directUrl = null
    if (url && !url.startsWith('/')) {
      if (url.startsWith('https://')) directUrl = url
      url = `/api/proxy/audio?url=${encodeURIComponent(url)}`
    }
    // 拿不到真实音频时不返回 demo，前端据此提示"无法获取"并跳过，url 保持为 null
    return c.json({ code: 200, data: { url, directUrl, availableQualities } })
  } catch {
    return c.json({ code: 200, data: { url: null, availableQualities: null } })
  }
})

// lx 音源状态：当前入库脚本的版本/更新时间，以及它是否为固定版
app.get('/api/lx-source', async (c) => {
  if (!c.env.DB) return c.json({ code: 500, message: 'DB not configured' })
  const status = await getLxSourceStatus(c.env.DB).catch(e => ({ configured: false, error: e.message }))
  return c.json({ code: 200, data: status })
})

// 音源脚本镜像：App 内直连版从这里取固定版脚本（比直连 GitHub raw 稳定）。
// 只下发哈希校验通过的固定版；D1 里是旧版或尚未入库时重定向到固定 commit 地址，
// App 端同样会验哈希，两道校验保证下发的脚本就是审查过的那一份
app.get('/api/lx-source/script', async (c) => {
  if (c.env.DB) {
    const script = await getLxSourceScript(c.env.DB).catch(() => null)
    if (script?.script && await isPinnedLxScript(script.script)) {
      return c.json({
        code: 200,
        data: { name: script.name, version: script.version, script: script.script, fetchedAt: script.fetchedAt }
      })
    }
  }
  return c.redirect(LX_PIN_URL, 302)
})

// 手动把 D1 中的脚本刷新为固定版（首次部署、或升级固定版本后执行一次）。
// 必须带管理员令牌：环境变量 LX_UPDATE_TOKEN 未配置时直接禁用，
// 旧版无鉴权 GET 任何人都能触发，已改为 POST + Bearer 令牌并做常数时间比较
app.post('/api/lx-source/update', async (c) => {
  const expected = String(c.env.LX_UPDATE_TOKEN || '')
  const provided = String(c.req.header('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!expected || !timingSafeEqual(provided, expected)) {
    return c.json({ code: 403, message: 'forbidden' }, 403)
  }
  if (!c.env.DB) return c.json({ code: 500, message: 'DB not configured' })
  const result = await updateLxSource(c.env.DB).catch(e => ({ ok: false, message: e.message }))
  return c.json({ code: 200, data: result })
})

// 常数时间字符串比较，避免通过响应耗时逐字符猜出令牌。参数：a/b - 待比较字符串
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

app.get('/api/song/lyrics', async (c) => {
  const platform = c.req.query('platform')
  const id = c.req.query('id')
  const mid = c.req.query('mid')
  const lyricUrl = c.req.query('lyricUrl')
  const contentId = c.req.query('contentId')
  if (!platform || !id) return c.json({ code: 400, message: 'platform and id required' })

  try {
    let lyrics = null
    switch (platform) {
      case '网易云音乐':
        lyrics = await netease.getLyrics(id)
        break
      case 'QQ音乐':
        lyrics = await qqmusic.getLyrics(mid || id)
        break
      case 'B站':
        lyrics = await bilibili.getLyrics(id, lyricUrl)
        break
      case '抖音':
      case '汽水音乐':
        if (lyricUrl) {
          // 与 Node 版同一写法（垫片 axios）：抖音歌词是 JSON 数组，需转成 LRC 格式
          const { data } = await axios.get(lyricUrl, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 8000 })
          if (Array.isArray(data)) {
            const lrc = data.map(line => {
              const t = parseFloat(line.timeId)
              const m = Math.floor(t / 60)
              const s = Math.floor(t % 60)
              const ms = Math.round((t - Math.floor(t)) * 100)
              return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}]${line.text}`
            }).join('\n')
            lyrics = { lyrics: lrc, transLyrics: '' }
          }
        }
        break
      case '咪咕音乐':
        lyrics = await migu.getLyrics(contentId || id)
        break
      case '酷我音乐':
        // 酷我歌词：解析 m.kuwo.cn 播放详情页 __NUXT__ 内嵌歌词
        lyrics = await kuwo.getLyrics(id)
        break
      case '酷狗音乐':
        // 酷狗官方歌词接口需要歌曲时长（毫秒），由前端传入 timelength
        lyrics = await kugou.getLyrics(id, c.req.query('timelength'))
        break
    }
    return c.json({
      code: 200,
      data: lyrics
        ? { lyrics: sanitizeLyricsText(lyrics.lyrics), transLyrics: sanitizeLyricsText(lyrics.transLyrics) }
        : { lyrics: '', transLyrics: '' }
    })
  } catch {
    return c.json({ code: 200, data: { lyrics: '', transLyrics: '' } })
  }
})

// 获取歌手歌曲：B站/抖音/咪咕无歌手专属接口时用 name 辅助搜索过滤，
// 咪咕/网易云/QQ/B站/抖音均支持分页（page 参数），返回 { songs, hasMore }
app.get('/api/song/artist', async (c) => {
  const platform = c.req.query('platform')
  const artistId = c.req.query('artistId')
  const name = c.req.query('name')
  const page = Number(c.req.query('page')) || 1
  if (!platform || !artistId) {
    return c.json({ code: 400, message: 'platform and artistId required' })
  }

  try {
    let songs = []
    let hasMore = false
    // 各平台 getArtistSongs 统一接收 (artistId, name, page) 并返回 { songs, hasMore }
    const r = await (async () => {
      switch (platform) {
        case '网易云音乐': return netease.getArtistSongs(artistId, name, page)
        case 'QQ音乐': return qqmusic.getArtistSongs(artistId, name, page)
        case 'B站': return bilibili.getArtistSongs(artistId, name, page)
        case '抖音': return douyin.getArtistSongs(artistId, name, page)
        case '咪咕音乐': return migu.getArtistSongs(artistId, name, page)
        default: return { songs: [], hasMore: false }
      }
    })()
    songs = r.songs || []
    hasMore = !!r.hasMore
    return c.json({ code: 200, data: { songs, hasMore } })
  } catch (e) {
    return c.json({ code: 500, message: e.message }, 500)
  }
})

// ==================== 防盗链代理 ====================
// 公共请求头：B站等来源校验 UA/Referer，缺失会被拒绝
const PROXY_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Referer': 'https://www.bilibili.com/'
}

// 代理已收紧（见 shared/proxy-core.js）：只允许已知平台 CDN 域名，
// 复用 SSRF 校验、重定向逐跳复检、响应头超时与体积上限，
// Content-Type 只放行图片/音频，防止借本站域名托管任意内容或探测内网。
// 临时放行新域名：Worker vars 里设 PROXY_EXTRA_HOSTS（逗号分隔后缀）
app.get('/api/proxy/image', async (c) => {
  const url = c.req.query('url')
  if (!url) return c.json({ code: 400, message: 'url required' }, 400)
  try {
    const upstream = await fetchProxyTarget(decodeURIComponent(url), {
      headers: PROXY_HEADERS,
      extraHosts: parseExtraHosts(c.env.PROXY_EXTRA_HOSTS),
      maxBytes: PROXY_IMAGE_MAX_BYTES
    })
    const contentType = allowedProxyContentType('image', upstream.headers.get('content-type'))
    if (!contentType) return c.json({ code: 502, message: 'upstream is not an image' }, 502)
    // Workers 下直接把上游 body 流式转给客户端，无需 Readable.fromWeb().pipe()
    return new Response(upstream.body, {
      headers: {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
        // 禁止浏览器把响应嗅探成 HTML 等其他类型在本域执行
        'X-Content-Type-Options': 'nosniff'
      }
    })
  } catch (e) {
    return c.json({ code: e.status || 502, message: e.message }, e.status || 502)
  }
})

app.get('/api/proxy/audio', async (c) => {
  const url = c.req.query('url')
  if (!url) return c.json({ code: 400, message: 'url required' }, 400)
  try {
    const range = c.req.header('range')
    const headers = { ...PROXY_HEADERS }
    // 拖动进度条依赖 Range 请求，原样转发给上游以拿到对应字节段
    if (range) headers['Range'] = range
    const upstream = await fetchProxyTarget(decodeURIComponent(url), {
      headers,
      extraHosts: parseExtraHosts(c.env.PROXY_EXTRA_HOSTS),
      maxBytes: PROXY_AUDIO_MAX_BYTES
    })
    const contentType = allowedProxyContentType('audio', upstream.headers.get('content-type') || 'audio/mpeg')
    if (!contentType) return c.json({ code: 502, message: 'upstream is not audio' }, 502)
    const resHeaders = new Headers({
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff'
    })
    // Content-Length / Content-Range 原样透传：前端进度条与断点续播依赖它们；
    // body 是原封不动的上游流，长度必然一致，手动设置是安全的
    if (upstream.headers.get('content-length')) resHeaders.set('Content-Length', upstream.headers.get('content-length'))
    if (upstream.headers.get('content-range')) resHeaders.set('Content-Range', upstream.headers.get('content-range'))
    // 以上游实际状态为准：带 Range 但上游回 200 全量时不能谎报 206，
    // 否则播放器会按字节段解析整首歌导致进度错乱
    return new Response(upstream.body, { status: upstream.status, headers: resHeaders })
  } catch (e) {
    return c.json({ code: e.status || 502, message: e.message }, e.status || 502)
  }
})

// ==================== APK 版本检查与下载（R2） ====================
// 对应 Node 版 server/downloads 目录：
//   R2 桶内文件布局与原目录一致：version.json + 胡桃音悦-x.x.x.apk
//   上传方式：npx wrangler r2 object put hutao-music-downloads/version.json --file=...
// 读取 version.json 并解析，桶不存在或内容非法均返回 no release（前端静默跳过更新检查）
async function readVersionJson(env) {
  if (!env.DOWNLOADS) return null
  const obj = await env.DOWNLOADS.get('version.json')
  if (!obj) return null
  // 与 Node 版一致：容忍 BOM 头
  const text = (await obj.text()).replace(/^\uFEFF/, '')
  try {
    const data = JSON.parse(text)
    if (!data || !data.version || !data.apkFile) return null
    return data
  } catch {
    return null
  }
}

app.get('/api/version', async (c) => {
  const data = await readVersionJson(c.env)
  if (!data) return c.json({ code: 404, message: 'no release' }, 404)
  // 带版本号的精确下载地址
  const versionedUrl = `/downloads/${encodeURIComponent(data.apkFile)}`
  // 固定URL：始终指向最新版文件名（带 ?v= 版本号绕浏览器缓存）
  const fixedUrl = `/downloads/${encodeURIComponent(data.apkFileFixed || '胡桃音悦.apk')}?v=${data.version}`
  return c.json({
    code: 200,
    data: {
      version: String(data.version),
      apkUrl: versionedUrl,
      apkUrlFixed: fixedUrl,
      notes: data.notes || ''
    }
  })
})

// APK 下载：固定URL（胡桃音悦.apk）302 到 version.json 记录的最新版文件名，绕浏览器缓存
app.get('/downloads/:name', async (c) => {
  // Hono 会自动对路由参数做 decodeURIComponent，得到原始中文文件名
  const name = c.req.param('name')
  if (!name) return c.text('not found', 404)

  // 固定URL 重定向逻辑（与 Node 版 /downloads/%E8%83%A1%E6%A1%83...apk 路由等价）
  if (name === '胡桃音悦.apk') {
    const data = await readVersionJson(c.env)
    if (data?.apkFile) {
      return c.redirect(`/downloads/${encodeURIComponent(data.apkFile)}`, 302)
    }
    // 兜底：尝试固定版本的文件名（与 Node 版 fallback 一致）
    return c.redirect('/downloads/%E8%83%A1%E6%A1%83%E9%9F%B3%E6%82%A6-1.0.4.apk', 302)
  }

  if (!c.env.DOWNLOADS) return c.text('storage not configured', 404)
  const obj = await c.env.DOWNLOADS.get(name)
  if (!obj) return c.text('not found', 404)

  const headers = new Headers({
    // 强制浏览器下载而非打开；Content-Type 优先用上传时记录的 httpMetadata
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream'
  })
  if (obj.size) headers.set('Content-Length', String(obj.size))
  return new Response(obj.body, { headers })
})

// 不再设 scheduled 定时任务：音源脚本已固定版本，升级走人工审查 +
// 带 LX_UPDATE_TOKEN 的 POST /api/lx-source/update（见上方端点注释）
export default {
  fetch: app.fetch
}

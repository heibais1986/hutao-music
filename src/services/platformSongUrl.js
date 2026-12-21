// 平台播放地址直连层：把 worker /api/song/url 的解析逻辑镜像到 App 内，
// 原生环境通过 CapacitorHttp 直连各平台官方 API 与第三方解析接口，
// Cloudflare Worker 不可达时播放地址照常能解析。
// 解析结果的处理与服务端一致：
// - https 直链 → 同时返回 directUrl（音频元素优先直连，速度最快）
//   与代理回退地址（直链被防盗链拦截时回退，走自建服务端）；
// - http 直链 → App 的 WebView origin 是 http（androidScheme: http），
//   不存在混合内容拦截，直接返回原始地址，无需代理。
// 搜索/播放地址解析中第三方 API 的 302 捕获由 axios 垫片的
// disableRedirects 映射实现（见 src/shims/axios.js）。
import * as netease from '../../server/services/netease.js'
import * as qqmusic from '../../server/services/qqmusic.js'
import * as bilibili from '../../server/services/bilibili.js'
import * as migu from '../../server/services/migu.js'
import * as kugou from '../../server/services/kugou.js'
import { neteaseThirdPartyApis } from '../../server/services/hutao-netease.js'
import { qqThirdPartyApis } from '../../server/services/hutao-qq.js'
import { kuwoThirdPartyApis } from '../../server/services/hutao-kuwo.js'
import { kugouThirdPartyApis } from '../../server/services/hutao-kugou.js'
import { fetchWithFallback } from '../../server/services/thirdPartyApis.js'
import { resolveViaLxSource } from './lxMusicSource'
import { resolveViaSongBridge, BRIDGE_PLATFORMS } from '../../server/services/songBridge.js'

// 与 api.js 相同的服务端基地址：https 直链的代理回退地址指向它
const API_ORIGIN = import.meta.env.VITE_API_BASE || ''

// 音质档位校验：与 worker 路由一致，非法值回退标准音质
function normalizeQuality(quality) {
  return ['standard', 'high', 'lossless'].includes(quality) ? quality : 'standard'
}

// 平台对应的第三方解析 API 集合（与 worker 路由一致）
function thirdPartyApisFor(platform) {
  if (platform === 'QQ音乐') return qqThirdPartyApis
  if (platform === '酷我音乐') return kuwoThirdPartyApis
  return neteaseThirdPartyApis
}

// 第三方 API 解析：先按目标音质取，取不到降级标准音质
async function resolveViaThirdParty(apis, id, quality) {
  const result = await fetchWithFallback(apis, id, quality)
  if (result?.url) return result.url
  if (quality !== 'standard') {
    const fallback = await fetchWithFallback(apis, id, 'standard')
    return fallback?.url || null
  }
  return null
}

/**
 * App 内直连解析播放地址，镜像 worker /api/song/url 的全部分支。
 * @param {object} p 与服务端接口参数一一对应：
 *   platform / id / quality('standard'|'high'|'lossless') / detect('1'|其他)
 *   source('thirdparty') / bvid / auid / mid / mediaMid / contentId /
 *   copyrightId / sourceUrl / musicId
 * @returns {Promise<{url: string|null, directUrl: string, availableQualities: string[]|null}>}
 *   url/directUrl 语义与服务端响应一致：url 可能为代理回退地址（相对服务端域名的
 *   绝对地址），directUrl 是优先使用的 https CDN 直链。
 */
export async function fetchSongUrlDirect(p) {
  const q = normalizeQuality(p.quality)
  let availableQualities = null
  let url = null

  if (p.source === 'thirdparty') {
    // 第三方搜索的歌曲：直接使用第三方 API
    const apis = thirdPartyApisFor(p.platform)
    if (p.detect === '1') {
      availableQualities = []
      const probes = [
        { q: 'lossless', quality: 'lossless' },
        { q: 'high', quality: 'high' },
        { q: 'standard', quality: 'standard' }
      ]
      for (const probe of probes) {
        try {
          const result = await Promise.race([
            fetchWithFallback(apis, p.id, probe.quality),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
          ])
          if (result?.url) availableQualities.push(probe.q)
        } catch { /* 探测失败跳过该音质 */ }
      }
      if (!availableQualities.length) availableQualities = ['standard']
    }
    url = await resolveViaThirdParty(apis, p.id, q)
  } else {
    // 官方搜索的歌曲：使用官方 API
    switch (p.platform) {
      case '网易云音乐':
        if (p.detect === '1') availableQualities = await netease.detectQualities(p.id)
        url = await netease.getSongUrl(p.id, q)
        if (!url && q !== 'standard') url = await netease.getSongUrl(p.id, 'standard')
        break
      case 'QQ音乐': {
        const mid = p.mid || p.id
        if (p.detect === '1') availableQualities = await qqmusic.detectQualities(mid, p.mediaMid)
        url = await qqmusic.getSongUrl(mid, p.mediaMid, q)
        if (!url && q !== 'standard') url = await qqmusic.getSongUrl(mid, p.mediaMid, 'standard')
        // 官方 QQ 解析对 VIP 歌曲拿不到直链（需登录），回退第三方解析链
        //（tang 对付费歌曲也能解析、vkeys 返回带 vkey 的官方 CDN 直链等 12 条线路，逐条降级到标准音质）
        if (!url) {
          for (const sessionQ of [...new Set([q, 'standard'])]) {
            try {
              const r = await fetchWithFallback(qqThirdPartyApis, mid, sessionQ)
              url = r?.url || null
            } catch { /* 单音质失败继续降档 */ }
            if (url) break
          }
        }
        break
      }
      case 'B站':
        // 音频馆歌曲走 auid；搜索到的音乐视频按 bvid 取真实的视频音频流
        if (p.auid) url = await bilibili.getSongUrl(p.auid)
        if (!url && p.bvid) url = await bilibili.getVideoUrl(p.bvid)
        break
      case '抖音':
      case '汽水音乐':
        url = p.sourceUrl || null
        break
      case '咪咕音乐': {
        const contentId = p.contentId || p.id
        if (p.detect === '1') availableQualities = await migu.detectQualities(contentId, p.copyrightId)
        url = await migu.getSongUrl(contentId, p.copyrightId, q)
        if (!url && q !== 'standard') url = await migu.getSongUrl(contentId, p.copyrightId, 'standard')
        break
      }
      case '酷我音乐': {
        // 酷我音乐官方播放 API 需要加密，与 worker 路由一致使用第三方 API
        url = await resolveViaThirdParty(kuwoThirdPartyApis, p.id, q)
        break
      }
      case '酷狗音乐': {
        // 酷狗官方播放接口无需签名：免费歌曲返回直链，付费歌曲 url 为空。
        // 官方取不到时依次回退第三方 API 解析 VIP 歌曲播放地址；音质档位逐级降档
        url = await kugou.getSongUrl(p.id)
        if (!url) {
          for (const sessionQ of [...new Set([q, 'standard'])]) {
            const kugouResult = await fetchWithFallback(kugouThirdPartyApis, p.id, sessionQ)
            url = kugouResult?.url || null
            if (url) break
          }
          // 第三方解析出的地址或为 http CDN、或为证书不匹配的 https 中转站，
          // 保留服务端音频代理作为回退通道（见下方 post 处理）
        }
        break
      }
      default:
        url = null
    }
  }

  // 官方与第三方解析都失败时，回退 lx 音源（qingliang 多线路并发取链，
  // App 内直连执行，脚本由 Worker 镜像每日更新；覆盖 QQ/网易/酷狗/酷我）
  if (!url && ['QQ音乐', '网易云音乐', '酷狗音乐', '酷我音乐'].includes(p.platform)) {
    try {
      const lxUrl = await resolveViaLxSource({
        platform: p.platform,
        platformId: p.id,
        copyrightId: p.copyrightId,
        title: p.title,
        artist: p.artist,
        album: p.album,
        durationMs: p.durationMs,
        quality: q
      })
      if (lxUrl) url = lxUrl
    } catch { /* lx 解析失败继续走后续兜底 */ }
  }

  // 酷狗 / 咪咕 / 网易云 VIP 的最后兜底：App 内直连其他平台找同曲原版直链，
  // 与服务端 / Worker 保持一致（严格匹配，见 server/services/songBridge.js）。
  // 网易云 VIP 歌匿名取不到直链，电台连播时最容易撞上「无法获取」，这里用别的平台顶上。
  if (!url && BRIDGE_PLATFORMS.includes(p.platform) && p.title) {
    try {
      const bridgeUrl = await resolveViaSongBridge({
        platform: p.platform,
        title: p.title,
        artist: p.artist,
        durationMs: p.durationMs
      })
      if (bridgeUrl) url = bridgeUrl
    } catch { /* 桥接失败保持 url 为 null */ }
  }

  if (!url) return { url: null, directUrl: '', availableQualities }

  // 与服务端响应同构：https 直链作为 directUrl 优先直连，
  // 代理地址作回退（指向自建服务端的音频代理）；
  // http 直链在 App 的 http origin 下可直接加载，无需代理
  let directUrl = ''
  let finalUrl = url
  if (url.startsWith('https://')) {
    directUrl = url
    if (API_ORIGIN) {
      finalUrl = `${API_ORIGIN}/api/proxy/audio?url=${encodeURIComponent(url)}`
    }
  }
  return { url: finalUrl, directUrl, availableQualities }
}

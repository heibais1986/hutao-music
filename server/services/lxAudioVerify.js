// lx 音源返回地址的真实性校验（Node 服务端与 Cloudflare Worker 共用）。
// 背景：2026-11-30 实测发现，社区音源在解析失败/无版权时会回落到一段固定占位音频
//（cdn-img.gitcode.com 上约 171KB 的短文件，通过 ?response-content-type=audio 伪装成音频），
// 且对酷狗/QQ/网易云不同歌曲返回同一个地址。音源脚本自带的 HEAD 校验会因 interval=0
// 或伪装后的 content-type 放过它，导致播放器「能出声但放的是错误内容」。
// 这里只在能明确证伪时拒绝，拿不到体积/请求失败时一律放行，避免误杀真实直链。

// 已知的图片/占位 CDN：命中即拒绝（正常音乐直链不会来自图片域名）
const PLACEHOLDER_HOSTS = ['cdn-img.gitcode.com']

// 同步判断是否为已知占位地址，不发起网络请求。
// App 的 WebView 里跨域 Range 请求会被 CORS 拦，故前端只用这一层轻量拦截，
// 服务端 / Worker 再叠加体积校验（见 isRealAudioUrl）。
// 参数：url - 待判断地址；返回 true 表示已确证为占位链接
export function isKnownPlaceholderUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  try {
    const host = new URL(url).hostname.toLowerCase()
    return PLACEHOLDER_HOSTS.some(h => host === h || host.endsWith('.' + h))
  } catch {
    return false
  }
}

// 音频体积下限：低于 300KB 基本不可能是完整音轨；
// 有歌曲时长时按 3KB/秒（约 24kbps）估算，比任何真实编码都保守，不会误杀低码率歌曲。
const MIN_AUDIO_BYTES = 300 * 1024

/**
 * 校验 lx 解析出的地址是否为真实可播放音频。
 * @param {string} url 待校验的直链
 * @param {number} durationSec 歌曲时长（秒），0 表示未知
 * @returns {Promise<boolean>} false 表示已确证为占位/非音频，应丢弃
 */
export async function isRealAudioUrl(url, durationSec = 0) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  if (isKnownPlaceholderUrl(url)) return false
  try {
    // 用 Range 只取前 1KB：拿到 Content-Range 的总长度即可判断，不下载整首
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    let res
    try {
      res = await fetch(url, {
        headers: { Range: 'bytes=0-1023', 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
        redirect: 'follow'
      })
    } finally {
      clearTimeout(timer)
    }
    if (res.status !== 200 && res.status !== 206) return true // 状态异常不确证，放行避免误杀
    const type = (res.headers.get('content-type') || '').toLowerCase()
    if (/image\/|text\/html|application\/json|text\/plain/.test(type)) return false
    // Content-Range 形如 "bytes 0-1023/171072"，末段即文件总大小
    const contentRange = res.headers.get('content-range') || ''
    const total = Number(contentRange.split('/').pop()) || Number(res.headers.get('content-length') || 0)
    if (total > 0) {
      const minimum = Math.max(MIN_AUDIO_BYTES, Math.round(durationSec) * 3000)
      if (total < minimum) return false
    }
    return true
  } catch {
    // 网络波动/超时不算证伪，放行由播放器自行处理，避免把可用直链误判为失败
    return true
  }
}

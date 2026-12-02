// 播放列表「下一首」预缓存：当前歌曲起播后，后台把下一首音频下载成 Blob 并生成本地 blob: 地址。
// 切到下一首时直接把 blob: 地址交给 <audio>，省去 CDN 解析 + 拖动进度 + 缓冲的等待，实现秒切。
//
// 设计取舍：
// - 只缓存 1 首、有 5 分钟时效，避免长列表/长时间挂机占用过多内存；命中校验按 songId + 音质隔离，
//   切到非缓存歌曲、切音质或缓存过期时旧条目自动淘汰。
// - blob: 地址是浏览器本地内存缓冲，命中后不重复消耗 CDN 流量；内嵌直链歌曲（抖音/汽水）同样可预缓存。
// - 直链优先、同源代理兜底（与播放/下载链路一致）；任一路径成功即写入缓存。
// - 预缓存是「尽力而为」的后台任务：失败静默忽略，切歌时仍按原来的网络解析链播放，不影响正常听歌。
import { getSongUrl, toAbsolute } from './api'
import { cloudAudioFor, cloudAudioUrl } from './audioCache'

const CACHE_TTL = 5 * 60 * 1000

// 当前缓存条目：{ id, quality, url, directUrl, blobUrl, cachedAt }
let entry = null
// 正在进行的预缓存：用 songId+quality 去重，避免切歌/重试重复下载整曲
let inFlight = null

// 缓存的音频地址是否可直接用于当前歌曲（按 id + 音质 + 时效性校验）
export function getCachedAudioUrl(song, quality) {
  if (!entry || !song || entry.id !== song.id || entry.quality !== quality) return ''
  if (Date.now() - entry.cachedAt > CACHE_TTL) {
    releaseCache()
    return ''
  }
  return entry.blobUrl
}

// 释放当前缓存：切歌到非缓存歌曲、缓存过期或组件销毁时调用，回收 blob 内存
export function releaseCache() {
  if (entry?.blobUrl) URL.revokeObjectURL(entry.blobUrl)
  entry = null
}

// 已收藏歌曲走服务器副本，自带直链（抖音/汽水等）直接用，其余向后端解析播放地址；
// 返回 { url, directUrl }，directUrl 为秒开直链，url 为可回退的同源代理地址。
async function resolveSources(song, quality) {
  const cloud = cloudAudioFor(song, quality)
  if (cloud) return { url: cloudAudioUrl(cloud), directUrl: '' }
  const embedded = toAbsolute(song.audioUrl || song.sourceUrl || '')
  if (embedded.startsWith('http://') || embedded.startsWith('https://')) {
    return { url: embedded, directUrl: '' }
  }
  const res = await getSongUrl(song, quality)
  const url = toAbsolute(res?.url || '')
  const directUrl = toAbsolute(res?.directUrl || '')
  return { url, directUrl }
}

// 下载音频并校验响应：403/404 页面或空响应不能当音频缓存，否则切歌时会拿到坏地址。
async function fetchAudioBlob(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const blob = await res.blob()
  if (!blob.size || blob.type.includes('json') || blob.type.includes('html')) {
    throw new Error('音频内容无效')
  }
  return blob
}

/**
 * 后台预缓存下一首歌（不阻塞当前播放）。
 * @param song 播放列表中的下一首歌曲；本地歌曲/无 id 歌曲直接跳过
 * @param quality 当前音质档位，缓存按音质隔离，切档后需重新缓存
 * @param sources 可选的 { url, directUrl }：复用已预取的播放地址，省一次后端解析请求
 */
export async function prefetchNextAudio(song, quality, sources) {
  if (!song || song.local || song.id == null || !song.id) return
  // 已有同曲同音质缓存或正在下载时不重复启动
  if (getCachedAudioUrl(song, quality) || inFlight?.key === `${song.id}|${quality}`) return
  const key = `${song.id}|${quality}`
  const task = (async () => {
    try {
      const src = sources || await resolveSources(song, quality)
      if (!src.url && !src.directUrl) return
      // 直链优先（更快），失败回退同源代理；代理也失败则放弃，交由切歌时正常解析。
      let blob
      try {
        blob = await fetchAudioBlob(src.directUrl || src.url)
      } catch {
        if (!src.url || src.url === src.directUrl) return
        blob = await fetchAudioBlob(src.url)
      }
      // 下载期间可能已切歌/换音质，只缓存仍是「下一首」的结果，避免缓存无效歌曲。
      if (inFlight?.key !== key) return
      releaseCache()
      entry = {
        id: song.id, quality,
        url: src.url, directUrl: src.directUrl,
        blobUrl: URL.createObjectURL(blob),
        cachedAt: Date.now()
      }
    } catch {
      // 预缓存失败不影响正常播放：切歌时按原逻辑重新取址。
    } finally {
      if (inFlight?.key === key) inFlight = null
    }
  })()
  inFlight = { key, task }
  return task
}

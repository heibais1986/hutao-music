// 收藏歌曲的云端音频副本编排：登录状态下，收藏时趁源链接还有效让服务端固化一份，
// 之后播放、拖动进度、下载都改用服务器副本，第三方直链失效也不影响。
//
// 本地 IndexedDB 仍是主数据源；缓存是「尽力而为」的后台任务，失败不阻塞收藏与播放。
// cloudAudio 字段会随收藏同步带到云端，其中只保存副本 key（不保存带签名的地址）；
// 播放/下载前用登录态现签 2 小时有效的短时链接，泄漏的链接过期即失效。
import { ref } from 'vue'
import { getToken, request } from './accountApi'
import { getSongUrl, toAbsolute } from './api'
import {
  addFavoriteChangeHook, getFavoriteRecords, updateFavoriteSongAudio
} from '../utils/storage'

const API_ORIGIN = import.meta.env.VITE_API_BASE || ''
const MAX_CONCURRENT = 2
const MAX_ATTEMPTS = 2
const RETRY_DELAY = 5000

export const audioCacheStatus = ref({ count: 0, bytes: 0, quotaBytes: 0 })
export const audioCachePending = ref(0)
// 副本版本号：缓存成功后自增，让列表徽标与当前播放的歌曲对象（可能是收藏前的旧引用）立即感知
export const audioCacheVersion = ref(0)
// 重试耗尽仍未固化的歌曲数与最近一次失败原因。此前界面只有「固化中 / 补传未完成」两种文案：
// 全部成功后也一直像在报错，真失败时又看不到原因。有了这两项才能如实展示状态。
export const audioCacheFailed = ref(0)
export const audioCacheFailReason = ref('')
// 是否已完成过一次收藏全量扫描：扫描前不知道哪些歌缺副本，不能断言「已全部固化」
export const audioCacheChecked = ref(false)

// 内存索引 songId -> cloudAudio：IndexedDB 写回不会更新页面里已有的 song 引用，
// 有了它「刚收藏完立刻播放」也能命中服务器副本。
const cloudAudioIndex = new Map()

let initialized = false
let pendingTimer = null
let running = 0
const queue = []
const inFlight = new Map()   // jobKey -> Promise
const attempts = new Map()   // jobKey -> 已尝试次数
const failedKeys = new Map() // jobKey -> 最近一次失败原因（重试耗尽后记入，成功后清除）
const retrying = new Set()   // 等待重试的 jobKey：这段时间任务不在队列里，但同样算「固化中」
// 队列代数：清空队列（退出登录/切换账号/登录失效）时自增，让尚未触发的重试定时器作废
let generation = 0

export function currentQuality() {
  try { return localStorage.getItem('playQuality') || 'standard' } catch { return 'standard' }
}

// 该歌曲在当前音质下是否已有可用的服务器副本（先查内存索引，再查歌曲对象自带字段）
export function cloudAudioFor(song, quality = currentQuality()) {
  if (song?.id != null) {
    const mem = cloudAudioIndex.get(String(song.id))
    if (mem && mem.key && mem.url && (!mem.quality || mem.quality === quality)) return mem
  }
  const ca = song?.cloudAudio
  if (!ca || !ca.key || !ca.url) return null
  if (ca.quality && ca.quality !== quality) return null
  return ca
}

// 已签链接的内存缓存 key -> { url, expiresAt }：同一首歌反复播放/拖动进度
// 不必每次都请求签名；提前 5 分钟视为过期，避免播到一半链接失效
const signedUrlCache = new Map()
const SIGN_REFRESH_MARGIN_MS = 5 * 60 * 1000

/**
 * 取得云端副本当前可用的播放地址：优先用未过期的已签链接，
 * 否则带登录态向后端现签。签名失败（旧后端/未登录/副本已清理）时
 * 回退到收藏记录里的原始地址，让播放层走原有的失败重试与重新固化流程。
 */
export async function resolveCloudAudioUrl(meta) {
  if (!meta?.key) return toAbsolute(meta?.url || '')
  const cached = signedUrlCache.get(meta.key)
  if (cached && cached.expiresAt - Date.now() > SIGN_REFRESH_MARGIN_MS) return cached.url
  try {
    const data = await request('/audio/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: meta.key })
    })
    if (!data?.url) throw new Error('服务端未返回签名地址')
    const url = toAbsolute(data.url)
    signedUrlCache.set(meta.key, { url, expiresAt: Number(data.urlExpiresAt) || (Date.now() + 60 * 60 * 1000) })
    return url
  } catch {
    return toAbsolute(meta.url || `/api/audio/${meta.key}`)
  }
}

function jobKey(song, quality) {
  return `${song.id}|${quality}`
}

// 固化请求交给服务端的必须是绝对地址。网页版 toAbsolute 返回的是同源相对路径
//（/api/proxy/audio?url=…，没有服务器域名可补），原样提交时服务端解析不出主机名，
// 会报「源地址格式不正确」——实测网页版只有带 CDN 直链的歌能固化成功。
// 只补全以单个 / 开头的相对路径，其余原样返回，交给服务端做格式与 SSRF 校验。
function absoluteUrl(url) {
  if (!url) return ''
  if (url.startsWith('/') && !url.startsWith('//')) {
    try { return new URL(url, globalThis.location?.origin).href } catch { return '' }
  }
  return url
}

async function resolveSourceUrl(song, quality) {
  // 自带直链（抖音/汽水等）优先：收藏时正是它有效的时刻
  const embedded = absoluteUrl(toAbsolute(song.audioUrl || song.sourceUrl || ''))
  if (embedded.startsWith('http://') || embedded.startsWith('https://')) return embedded
  const res = await getSongUrl(song, quality)
  const chosen = absoluteUrl(toAbsolute(res?.directUrl || res?.url || ''))
  return chosen.startsWith('http://') || chosen.startsWith('https://') ? chosen : ''
}

async function cacheOne(job) {
  const { song, quality, key } = job
  try {
    const sourceUrl = await resolveSourceUrl(song, quality)
    if (!sourceUrl) throw new Error('无法取得可用的音频源地址')
    const data = await request('/audio/cache', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: song.platform || '',
        songId: String(song.id),
        quality,
        sourceUrl,
        title: song.title || '',
        artist: song.artist || ''
      })
    })
    if (!data?.key || !data?.url) throw new Error('服务端未返回副本地址')
    // 收藏记录里只存无签名的副本路径：签名地址会过期且不应随收藏同步扩散，
    // 播放前由 resolveCloudAudioUrl 现签；刚签发的地址顺手进内存缓存
    if (data.urlExpiresAt) {
      signedUrlCache.set(data.key, { url: toAbsolute(data.url), expiresAt: Number(data.urlExpiresAt) })
    }
    const meta = {
      key: data.key, url: `/api/audio/${data.key}`, size: data.size,
      contentType: data.contentType, fileName: data.fileName,
      quality: data.quality || quality, cachedAt: data.cachedAt
    }
    await updateFavoriteSongAudio(song.id, meta)
    cloudAudioIndex.set(String(song.id), meta)
    audioCacheVersion.value++
    attempts.delete(key)
    failedKeys.delete(key)
    syncFailedState()
    refreshAudioCacheStatus()
    return meta
  } catch (e) {
    if (!getToken()) {
      // token 已失效：清空剩余任务，等重新登录后再补
      queue.length = 0
      attempts.clear()
      throw e
    }
    const used = (attempts.get(key) || 0) + 1
    if (used < MAX_ATTEMPTS) {
      attempts.set(key, used)
      // 记下代数：等待期间若已退出登录/切换账号（队列被清空），这次重试作废
      const gen = generation
      retrying.add(key)
      updatePending()
      setTimeout(() => {
        retrying.delete(key)
        updatePending()
        if (gen === generation) enqueue({ song, quality, key })
      }, RETRY_DELAY)
    } else {
      attempts.delete(key)
      // 重试耗尽：记下原因供界面展示，之后不再自动排队，等下次扫描或手动补传
      failedKeys.delete(key)
      failedKeys.set(key, e?.message || '未知错误')
      syncFailedState()
      console.warn('收藏音频固化失败:', song.title, e?.message || e)
    }
    throw e
  }
}

// 界面显示的「固化中 N」= 排队 + 执行中 + 等待重试。
// 等待重试的这几秒任务不在队列里，不计入的话会短暂误显示成「已全部固化」
function updatePending() {
  audioCachePending.value = queue.length + running + retrying.size
}

// 把失败表同步成界面用的 ref；Map 保持插入顺序，先删再插让最新失败的排在末尾
function syncFailedState() {
  audioCacheFailed.value = failedKeys.size
  audioCacheFailReason.value = failedKeys.size ? [...failedKeys.values()][failedKeys.size - 1] : ''
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    const job = queue.shift()
    running++
    const p = cacheOne(job).finally(() => {
      running--
      inFlight.delete(job.key)
      updatePending()
      pump()
    })
    inFlight.set(job.key, p)
  }
  updatePending()
}

function enqueue(job) {
  if (inFlight.has(job.key) || queue.some(j => j.key === job.key)) return inFlight.get(job.key)
  queue.push(job)
  updatePending()
  pump()
}

/**
 * 把一首歌加入固化队列；已有副本、未登录、本地歌曲都直接跳过。
 * force=true 用于副本地址失效时的重新固化（忽略已有的 cloudAudio 标记）。
 */
export function ensureAudioCached(song, quality = currentQuality(), force = false) {
  if (!song || song.id == null || song.local || !getToken()) return Promise.resolve(null)
  if (!force) {
    const cached = cloudAudioFor(song, quality)
    if (cached) return Promise.resolve(cached)
  }
  const key = jobKey(song, quality)
  const existing = inFlight.get(key)
  if (existing) return existing
  const job = { song, quality, key }
  enqueue(job)
  return inFlight.get(key) || Promise.resolve(null)
}

/** 扫描全部收藏，补齐尚未固化的歌曲（登录恢复、手动补传、网络恢复时调用） */
export async function ensurePendingAudioCaches() {
  if (!getToken()) return
  let records = []
  try { records = await getFavoriteRecords() } catch { return }
  // 仍在收藏、且当前音质还没有副本的歌曲 id，用于清理失败表里的过期条目
  const unfinished = new Set()
  for (const r of records) {
    if (r.deleted || !r.song) continue
    // 登录恢复 / 换设备后把已有副本灌回内存索引，旧 song 引用也能直接命中
    const ca = r.song.cloudAudio
    if (ca?.key && ca?.url) cloudAudioIndex.set(String(r.song.id), ca)
    if (!cloudAudioFor(r.song)) unfinished.add(String(r.song.id))
    ensureAudioCached(r.song)
  }
  // 失败表只保留「仍缺副本」的歌曲：已取消收藏、或副本已从其他设备同步过来的，
  // 不再计入未固化数，避免界面一直残留「N 首未固化」
  let pruned = false
  for (const k of [...failedKeys.keys()]) {
    // jobKey 形如「歌曲id|音质」，用最后一次出现的竖线切分，兼容 id 本身含竖线的情况
    if (unfinished.has(k.slice(0, k.lastIndexOf('|')))) continue
    failedKeys.delete(k)
    pruned = true
  }
  if (pruned) syncFailedState()
  audioCacheChecked.value = true
}

/** 退出登录、登录态失效或切换账号时清空内存副本索引，避免跨账号串扰 */
export function resetAudioCacheIndex() {
  cloudAudioIndex.clear()
  signedUrlCache.clear()
  audioCacheVersion.value++
  audioCacheStatus.value = { count: 0, bytes: 0, quotaBytes: 0 }
  // 清空队列的同时让未触发的重试定时器作废，避免旧账号的任务在切换后继续执行；
  // 正在执行中的任务无法中断，结束后由 updatePending 重新结算
  generation++
  retrying.clear()
  queue.length = 0
  attempts.clear()
  failedKeys.clear()
  syncFailedState()
  audioCacheChecked.value = false
  updatePending()
}

export async function refreshAudioCacheStatus() {
  if (!getToken()) {
    audioCacheStatus.value = { count: 0, bytes: 0, quotaBytes: 0 }
    return
  }
  try {
    const data = await request('/audio/status')
    audioCacheStatus.value = {
      count: Number(data?.count || 0),
      bytes: Number(data?.bytes || 0),
      quotaBytes: Number(data?.quotaBytes || 0)
    }
  } catch {
    // 状态查询失败不影响已有副本的播放，下次操作会再刷新
  }
}

function schedulePending(delay = 600) {
  clearTimeout(pendingTimer)
  pendingTimer = setTimeout(() => {
    ensurePendingAudioCaches()
    refreshAudioCacheStatus()
  }, delay)
}

export function initAudioCache() {
  if (initialized) return
  initialized = true
  // 收藏变更（含另一台设备同步过来的新收藏）后补齐副本
  addFavoriteChangeHook(() => schedulePending(500))
  window.addEventListener?.('online', () => schedulePending(400))
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) schedulePending(800)
  })
  schedulePending(800)
}

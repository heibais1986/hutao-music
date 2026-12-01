// 云端收藏同步编排：登录时双向合并，任意收藏变更后去抖上传。
// 本地 IndexedDB 始终是主数据源（离线可用、UI 即时响应），云端同步失败不阻塞本地操作。
import { mergeFavoriteRecords, setFavoriteChangeHook } from '../utils/storage'
import { fetchFavoriteRecords, pushFavoriteRecords } from './accountApi'
import { useAccountStore } from '../stores/account'
import { usePlayerStore } from '../stores/player'
import { ensurePendingAudioCaches, refreshAudioCacheStatus } from './audioCache'

const SYNC_DEBOUNCE = 800
let timer = null
let running = false
let rerun = false
let initialized = false

export function initFavoriteSync() {
  if (initialized) return
  initialized = true
  setFavoriteChangeHook(() => scheduleSync())
  // 网络恢复或切回前台时补一次同步，覆盖离线期间产生的本地变更
  window.addEventListener?.('online', () => scheduleSync(300))
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) scheduleSync(600)
  })
}

export function scheduleSync(delay = SYNC_DEBOUNCE) {
  const account = useAccountStore()
  if (!account.isLoggedIn) return
  clearTimeout(timer)
  timer = setTimeout(() => { syncNow() }, delay)
}

export async function syncNow() {
  const account = useAccountStore()
  if (!account.isLoggedIn) return
  if (running) { rerun = true; return }
  running = true
  account.syncing = true
  try {
    // 1) 拉云端 → 与本地按 ts 做 LWW 合并 → 写回本地
    const remote = await fetchFavoriteRecords()
    const merged = await mergeFavoriteRecords(remote)
    // 2) 上传合并结果；服务端再合并一次并返回权威全量（覆盖并发上传）
    const authoritative = await pushFavoriteRecords(merged)
    // 3) 用权威结果对齐本地，并通知所有收藏列表刷新
    await mergeFavoriteRecords(authoritative)
    account.lastSyncedAt = Date.now()
    account.error = ''
    usePlayerStore().touchFavVersion()
    // 同步完成后补齐云端音频副本：新收藏、另一台设备带过来的收藏、之前失败的重试
    ensurePendingAudioCaches()
    refreshAudioCacheStatus()
  } catch (e) {
    account.error = e?.message || '收藏同步失败，将在下次操作后重试'
    console.warn('收藏同步失败:', e?.message || e)
  } finally {
    running = false
    account.syncing = false
    if (rerun) { rerun = false; scheduleSync(1500) }
  }
}

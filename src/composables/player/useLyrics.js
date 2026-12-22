// 歌词：解析 [mm:ss.xx] 时间轴、当前行、timeupdate 进度落盘与歌词面板滚动。
import { ref, computed, nextTick } from 'vue'
import { nativeUpdateState } from '../../utils/nativeMedia'

/**
 * 歌词解析与进度同步
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function useLyrics(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { updateLyrics })

  const lyricsRef = ref(null)
  const lyricActiveEl = ref(null)

  const parsedLyrics = computed(() => {
    const lines = store.rawLyrics.split('\n')
    const result = []
    for (const line of lines) {
      const match = line.match(/\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/)
      if (match) {
        const m = parseInt(match[1])
        const s = parseInt(match[2])
        const ms = parseInt(match[3].padEnd(3, '0'))
        result.push({ time: m * 60 + s + ms / 1000, text: match[4].trim() })
      }
    }
    return result.sort((a, b) => a.time - b.time)
  })

  // 迷你播放条副行：当前唱到的歌词（网易云惯例）；还没唱到或无歌词时回退歌手名
  const lyricLine = computed(() => {
    const line = parsedLyrics.value[store.currentLyricIndex]
    const text = line ? line.text.trim() : ''
    return text || store.currentSong?.artist || ''
  })

  // 进度落盘节流：timeupdate 约每秒 4 次，不必每次都写 localStorage。
  let lastPersistAt = 0

  function updateLyrics() {
    store.currentTime = s.audio.currentTime
    // 顺带把播放进度同步给 Android 通知栏（nativeUpdateState 内部按签名节流，约 15 秒一次）
    api.pushNativeState()
    // 每 5 秒落盘一次进度，兼顾后台被回收后的续播精度与 localStorage 写入频率。
    const now = Date.now()
    if (now - lastPersistAt > 5000) {
      lastPersistAt = now
      store.persistPlayback()
    }
    if (!parsedLyrics.value.length) return
    const t = s.audio.currentTime
    let idx = -1
    for (let i = parsedLyrics.value.length - 1; i >= 0; i--) {
      if (t >= parsedLyrics.value[i].time) { idx = i; break }
    }
    if (idx !== store.currentLyricIndex) {
      store.currentLyricIndex = idx
      if (idx >= 0) {
        nextTick(() => {
          lyricActiveEl.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        })
      }
    }
  }
  return { parsedLyrics, lyricLine, lyricsRef, lyricActiveEl }
}

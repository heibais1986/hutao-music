import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import {
  getPlaylist, savePlaylist, addRecentPlay, getVolume, saveVolume,
  getPlaybackSession, savePlaybackSession, clearPlaybackSession
} from '../utils/storage'

// 收藏/历史改用 IndexedDB 后 addRecentPlay 为异步，播放流程不等待返回值，静默失败即可
function recordRecent(song) {
  addRecentPlay(song).catch(() => {})
}

export const usePlayerStore = defineStore('player', () => {
  const playlist = ref(getPlaylist())
  // 启动时恢复上次播放会话：只恢复歌曲/索引/进度/模式，不自动出声，
  // 避免 WebView 被系统回收后重新打开 App 时进度归零、播放按钮无歌可播。
  const savedSession = getPlaybackSession()
  const restoredSong = savedSession?.song || null
  const currentSong = ref(restoredSong)
  const currentIndex = ref(restoredSong ? playlist.value.findIndex(s => s.id === restoredSong.id) : -1)
  const isPlaying = ref(false)
  const volume = ref(getVolume())
  const currentTime = ref(Number(savedSession?.time) || 0)
  const duration = ref(Number(savedSession?.duration) || 0)
  const playMode = ref(['sequence', 'loop', 'random'].includes(savedSession?.playMode) ? savedSession.playMode : 'sequence')
  const showPlaylist = ref(false)
  const rawLyrics = ref('')
  const rawTransLyrics = ref('')
  const currentLyricIndex = ref(-1)
  // 桌面歌词开关持久化：App 用户开启后重启仍保持，不用每次重新打开
  const desktopLyrics = ref(localStorage.getItem('hutao_dl_on') === '1')
  watch(desktopLyrics, v => localStorage.setItem('hutao_dl_on', v ? '1' : '0'))
  const showLyricsPanel = ref(false)
  const seekTime = ref(-1)
  // 收藏变更版本号：任意入口（播放条/榜单/歌曲卡）收藏变动后 +1，首页据此刷新"我的喜欢"列表
  const favVersion = ref(0)
  // 下载变更版本号：任意入口下载/删除本地歌曲后 +1，各列表据此刷新"已下载"标记
  const dlVersion = ref(0)

  const playModes = ['sequence', 'loop', 'random']

  const nextMode = computed(() => playModes[(playModes.indexOf(playMode.value) + 1) % playModes.length])

  // 把当前播放会话写入 localStorage；进度由 PlayerBar 的 timeupdate 低频刷新，
  // 切歌/暂停/切模式等关键状态变化时立即保存，保证后台被回收后仍能续播。
  function persistPlayback() {
    if (!currentSong.value) {
      clearPlaybackSession()
      return
    }
    savePlaybackSession({
      song: currentSong.value,
      index: currentIndex.value,
      time: currentTime.value,
      duration: duration.value,
      playMode: playMode.value,
      savedAt: Date.now()
    })
  }

  function playSong(song) {
    currentSong.value = song
    const idx = playlist.value.findIndex(s => s.id === song.id)
    if (idx === -1) {
      playlist.value.unshift(song)
      currentIndex.value = 0
    } else {
      currentIndex.value = idx
    }
    currentTime.value = 0
    duration.value = 0
    savePlaylist(playlist.value)
    recordRecent(song)
    isPlaying.value = true
    persistPlayback()
  }

  function togglePlay() {
    if (currentSong.value) {
      isPlaying.value = !isPlaying.value
      persistPlayback()
    }
  }

  // 随机播放取下一首的索引：排除当前正在播的歌曲，避免连着抽到同一首。
  // 做法是在"去掉自己"后的 len-1 个候选里等概率抽一个，再往后偏移映射回原索引，
  // 这样每个候选概率仍相等（1/(len-1)），也不会像反复重抽那样有收敛问题。
  function randomOtherIndex() {
    const len = playlist.value.length
    if (len <= 1) return Math.max(currentIndex.value, 0)
    // 当前索引失效（-1，例如恢复的歌曲不在列表里）时没有"自己"要排除，直接全列表等概率抽
    if (currentIndex.value < 0) return Math.floor(Math.random() * len)
    return (currentIndex.value + 1 + Math.floor(Math.random() * (len - 1))) % len
  }

  function playNext() {
    if (playlist.value.length === 0) return
    if (playMode.value === 'random') {
      currentIndex.value = randomOtherIndex()
    } else {
      currentIndex.value = (currentIndex.value + 1) % playlist.value.length
    }
    currentSong.value = playlist.value[currentIndex.value]
    currentTime.value = 0
    duration.value = 0
    recordRecent(currentSong.value)
    isPlaying.value = true
    persistPlayback()
  }

  function playPrev() {
    if (playlist.value.length === 0) return
    if (playMode.value === 'random') {
      // 随机模式下"上一首"没有历史可回溯，同样随机取一首不是当前歌曲的
      currentIndex.value = randomOtherIndex()
    } else {
      currentIndex.value = (currentIndex.value - 1 + playlist.value.length) % playlist.value.length
    }
    currentSong.value = playlist.value[currentIndex.value]
    currentTime.value = 0
    duration.value = 0
    recordRecent(currentSong.value)
    isPlaying.value = true
    persistPlayback()
  }

  function addToPlaylist(song) {
    if (!playlist.value.find(s => s.id === song.id)) {
      playlist.value.push(song)
      savePlaylist(playlist.value)
    }
  }

  function removeFromPlaylist(songId) {
    const idx = playlist.value.findIndex(s => s.id === songId)
    if (idx === -1) return
    if (idx === currentIndex.value) {
      if (playlist.value.length === 1) {
        currentSong.value = null
        currentIndex.value = -1
        isPlaying.value = false
        currentTime.value = 0
        duration.value = 0
      } else {
        currentIndex.value = idx % (playlist.value.length - 1)
        currentSong.value = playlist.value[currentIndex.value]
        currentTime.value = 0
        duration.value = 0
      }
    } else if (idx < currentIndex.value) {
      currentIndex.value--
    }
    playlist.value.splice(idx, 1)
    savePlaylist(playlist.value)
    persistPlayback()
  }

  function clearPlaylist() {
    playlist.value = []
    currentSong.value = null
    currentIndex.value = -1
    isPlaying.value = false
    currentTime.value = 0
    duration.value = 0
    savePlaylist(playlist.value)
    clearPlaybackSession()
  }

  function setVolume(v) {
    volume.value = v
    saveVolume(v)
  }

  function togglePlayMode() {
    playMode.value = nextMode.value
    persistPlayback()
  }

  function togglePlaylist() {
    showPlaylist.value = !showPlaylist.value
  }

  // 关闭播放列表面板（供面板内关闭按钮使用）
  function closePlaylist() {
    showPlaylist.value = false
  }

  // 播放全部：清空原播放列表并替换为传入列表，从第一首开始播放
  function playAll(songs) {
    if (!songs?.length) return
    playlist.value = [...songs]
    currentIndex.value = 0
    currentSong.value = songs[0]
    currentTime.value = 0
    duration.value = 0
    savePlaylist(playlist.value)
    recordRecent(currentSong.value)
    isPlaying.value = true
    persistPlayback()
  }

  // 通知收藏列表变更（首页据此刷新"我的喜欢"）
  function touchFavVersion() {
    favVersion.value++
  }

  // 通知本地下载列表变更（歌曲卡/榜单/我的页据此刷新已下载状态）
  function touchDlVersion() {
    dlVersion.value++
  }

  return {
    currentSong, playlist, currentIndex, isPlaying, volume, currentTime, duration,
    playMode,     showPlaylist, playModes, nextMode,
    rawLyrics, rawTransLyrics, currentLyricIndex, desktopLyrics, showLyricsPanel, seekTime, favVersion, dlVersion,
    playSong, togglePlay, playNext, playPrev, randomOtherIndex, addToPlaylist, removeFromPlaylist,
    clearPlaylist, setVolume, togglePlayMode, togglePlaylist, closePlaylist, playAll, touchFavVersion, touchDlVersion,
    persistPlayback
  }
})

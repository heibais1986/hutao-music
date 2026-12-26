// 界面动作：收藏、下载、单曲电台入口、歌词页跳转、时间格式化与图片兜底。
import { ref, computed } from 'vue'
import { addFavorite, removeFavorite } from '../../utils/storage'
import { downloadSongToLocal } from '../../utils/localMusic'

/**
 * 收藏、下载、电台与界面动作
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function usePlayerActions(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { clearActionTimers, downloadSong, formatTime, goLyrics, onCoverClick, onImgError, onPlayerBarClick, onRadio, seekTo, showDlToast, showRadioToast, toggleFav })

  const anim = ref('')
  let animTimer = null

  const favClass = computed(() => {
    const c = { favorited: ui.isFav.value }
    if (anim.value) c[anim.value] = true
    return c
  })

  // 清理收藏动画与轻提示定时器：供 index.js 卸载时调用，避免残留回调
  function clearActionTimers() {
    if (animTimer) { clearTimeout(animTimer); animTimer = null }
    if (dlToastTimer) { clearTimeout(dlToastTimer); dlToastTimer = null }
    if (radioToastTimer) { clearTimeout(radioToastTimer); radioToastTimer = null }
  }

  // 点击封面：先关闭播放列表，再打开歌词界面
  function onCoverClick() {
    if (store.showPlaylist) {
      store.closePlaylist()
    }
    api.goLyrics()
  }

  // 点击播放条区域：如果点击的不是播放列表内部或播放列表按钮，关闭播放列表
  function onPlayerBarClick(e) {
    if (!store.showPlaylist) return
    // 检查点击目标是否在播放列表内部
    const playlistEl = document.querySelector('.playlist-panel')
    if (playlistEl && playlistEl.contains(e.target)) return
    // 检查点击目标是否是播放列表按钮（包含 ☰ 图标的按钮）
    if (e.target.closest('.playlist-toggle-btn')) return
    // 点击的是播放列表外部，关闭播放列表
    store.closePlaylist()
  }

  function goLyrics() {
    if (router.currentRoute.value.path === '/lyrics') {
      router.back()
    } else {
      router.push('/lyrics')
    }
  }

  function seekTo(time) {
    store.seekTime = time
  }
  // APK 存真实文件、网页版存 IndexedDB 并触发浏览器下载。
  const dlBusy = ref(false)
  const dlToast = ref('')
  let dlToastTimer = null

  function showDlToast(msg) {
    dlToast.value = msg
    clearTimeout(dlToastTimer)
    dlToastTimer = setTimeout(() => { dlToast.value = '' }, 2200)
  }

  async function downloadSong() {
    if (!store.currentSong || dlBusy.value) return
    dlBusy.value = true
    try {
      await downloadSongToLocal(store.currentSong, ui.quality.value)
      store.touchDlVersion()
      api.showDlToast('已保存到「我的-本地音乐」')
    } catch (e) {
      api.showDlToast(`下载失败：${e.message || '网络异常'}`)
    } finally {
      dlBusy.value = false
    }
  }

  // 单曲电台：以当前播放的歌为种子，拉一批相似歌曲接管播放队列
  const radioToast = ref('')
  let radioToastTimer = null

  function showRadioToast(msg) {
    radioToast.value = msg
    clearTimeout(radioToastTimer)
    radioToastTimer = setTimeout(() => { radioToast.value = '' }, 2200)
  }

  async function onRadio() {
    if (!store.currentSong) return
    // 正在生成电台时不再重复触发（store 侧已按代次丢弃旧请求，这里只是避免无谓的请求）
    if (store.radioLoadingId) return
    // 电台开始后当前播放的歌就是种子歌，标题在播放前先取一份，避免中途切歌导致文案对不上
    const seedTitle = store.currentSong.title
    const res = await store.startRadio(store.currentSong)
    if (res.ok) {
      api.showRadioToast(`电台已开启 · 基于《${seedTitle}》`)
    } else {
      api.showRadioToast(res.message || '电台启动失败')
    }
  }


  async function toggleFav() {
    if (!store.currentSong) return
    ui.isFav.value = !ui.isFav.value
    anim.value = ui.isFav.value ? 'fav-anim-love' : 'fav-anim-break'
    clearTimeout(animTimer)
    animTimer = setTimeout(() => { anim.value = '' }, 800)
    try {
      if (ui.isFav.value) {
        await addFavorite(store.currentSong)
      } else {
        await removeFavorite(store.currentSong.id)
      }
      // 通知首页刷新"我的喜欢"列表
      store.touchFavVersion()
    } catch { /* 忽略落盘失败，UI 已即时反馈 */ }
  }

  function formatTime(t) {
    if (!t || isNaN(t)) return '0:00'
    const m = Math.floor(t / 60)
    const s = Math.floor(t % 60)
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  function onImgError(e) {
    e.target.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect fill="%23333" width="200" height="200"/><text fill="%23666" font-size="14" text-anchor="middle" x="100" y="105">暂无图片</text></svg>'
  }
  return { anim, favClass, toggleFav, onCoverClick, onPlayerBarClick, goLyrics, seekTo, formatTime, onImgError, dlBusy, dlToast, downloadSong, radioToast, onRadio }
}

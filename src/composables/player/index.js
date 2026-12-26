// 播放器组装层：创建共享运行时，按依赖顺序组装各 composable，接管挂载/卸载生命周期。
// 模板需要的绑定全部由这里返回，PlayerBar.vue 的 <template> 因此无需改动。
import { computed, onMounted, onUnmounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { usePlayerStore } from '../../stores/player'
import { releaseCache, releaseUsedCache } from '../../services/nextSongCache'
import { sleepActive, sleepMinutes, sleepRemainingLabel, sleepPresets, onSleepExpire } from '../../utils/sleepTimer'
import { nativeSetPlaybackActive, unregisterNativeMediaCommands, isNativeApp, watchWebAudioOutputDisconnect } from '../../utils/nativeMedia'
import { createPlayerRuntime } from './runtime'
import { usePlaybackResume } from './usePlaybackResume'
import { useNativeMedia } from './useNativeMedia'
import { useAudioEngine } from './useAudioEngine'
import { useLyrics } from './useLyrics'
import { usePlayerSettings } from './usePlayerSettings'
import { usePlayerGestures } from './usePlayerGestures'
import { usePlayerActions } from './usePlayerActions'

/**
 * 组装播放器全部逻辑并返回模板绑定。
 * @returns 模板直接使用的状态与方法（含 ref，<script setup> 会自动解包）
 */
export function usePlayerController() {
  const store = usePlayerStore()
  const router = useRouter()
  const route = useRoute()
  const rt = createPlayerRuntime(store)
  rt.router = router
  rt.route = route
  const { s, ui, api } = rt

  // 组装顺序有讲究：useAudioEngine 里的 watch({ immediate: true }) 在组装期就会执行回调，
  // 回调经 api 调用续播/原生模块的方法，所以 engine 必须最后组装；
  // 各 useXxx 都在函数体开头就注册了 api，函数声明提升保证注册时函数已存在。
  const resume = usePlaybackResume(rt)
  const native = useNativeMedia(rt)
  const lyrics = useLyrics(rt)
  const settings = usePlayerSettings(rt)
  const gestures = usePlayerGestures(rt)
  const actions = usePlayerActions(rt)
  const engine = useAudioEngine(rt)

  // 手机歌词页 = 全屏播放器：播放条在此路由展开为网易云式控制面板（样式见 .full-mode 媒体查询）
  const isFullPlayer = computed(() => route.path === '/lyrics')
  // 歌词条是否真的占据播放栏上方槽位：与 DesktopLyrics 的 visible 条件保持一致，
  // 仅在它显示时让频谱退出，避免面板展开或歌词页出现"歌词与频谱都不显示"的空白。
  // 桌面歌词默认开启后频谱默认让位，用户关闭歌词即可恢复频谱。
  const lyricsDockVisible = computed(() =>
    store.desktopLyrics && !!store.currentSong &&
    !store.showPlaylist && !store.showLyricsPanel && !isFullPlayer.value)
  // 网页版「耳机/蓝牙断开」监听的卸载函数（App 内由原生插件负责，返回空函数）
  let unwatchHeadset = null

  onMounted(() => {
    api.initAudio()
    api.setupMediaSession()
    // 睡眠定时到点：只在播放中才暂停（用户可能已在倒计时期间手动暂停），
    // 走 togglePlay 让 isPlaying 监听统一处理暂停媒体、释放原生焦点并落盘进度。
    onSleepExpire(() => {
      if (store.isPlaying) store.togglePlay()
    })
    // 网页版浏览器：音频输出设备被移除（拔耳机 / 蓝牙断开）时暂停；
    // App 内由原生 MusicControlPlugin 处理，这里返回空函数
    unwatchHeadset = watchWebAudioOutputDisconnect(api.handleHeadsetDisconnect)
    document.addEventListener('click', api.onDocClick)
    // 捕获阶段注册一次性手势解锁：确保首次点击/触摸在用户手势栈内恢复 AudioContext
    document.addEventListener('click', api.onFirstGesture, { capture: true, once: true })
    document.addEventListener('touchstart', api.onFirstGesture, { capture: true, once: true })
    // 启动恢复：watcher immediate 在 s.audio 初始化前被跳过，这里补加载上次歌曲。
    // 不自动出声，只重新取址并定位到保存的进度，用户点播放即可续播。
    if (store.currentSong) {
      api.loadSong(store.currentSong, {
        resumeTime: store.currentTime,
        autoplay: false,
        forceRefresh: true
      })
    }
  })

  onUnmounted(() => {
    // 销毁时取消所有续播任务并释放原生焦点，防止延迟回调引用已销毁组件。
    api.clearInterruptionResume()
    if (isNativeApp()) nativeSetPlaybackActive(false)
    // 通过模块暴露的清理函数销毁引擎与动作层定时器（原直接引用局部变量会抛 ReferenceError 中断后续卸载）
    api.clearEngineTimers()
    api.clearActionTimers()
    if (unwatchHeadset) { unwatchHeadset(); unwatchHeadset = null }
    // 组件销毁前保存进度，避免路由切换/WebView 重载丢失续播位置。
    api.saveProgressOnHide()
    // 回收预缓存的 blob 地址，避免路由切换后残留内存占用（待命 + 正在使用两份都回收）。
    releaseCache()
    releaseUsedCache()
    // 注销睡眠定时到期回调，避免组件销毁后残留闭包引用。
    onSleepExpire(null)
    // 移除原生播控命令入口，避免残留回调引用已销毁组件
    unregisterNativeMediaCommands()
    // 成对移除「原子岛开关变更」监听（api.pushNativeState 是组件内稳定引用，可直接移除）
    window.removeEventListener('hutao-native-refresh', api.pushNativeState)
    document.removeEventListener('click', api.onDocClick)
    document.removeEventListener('visibilitychange', api.onVisibilityChange)
    window.removeEventListener('focus', api.onWindowFocus)
    window.removeEventListener('pageshow', api.onWindowFocus)
    window.removeEventListener('pagehide', api.saveProgressOnHide)
    window.removeEventListener('beforeunload', api.saveProgressOnHide)
    window.removeEventListener('online', api.onNetworkOnline)
    document.removeEventListener('mousemove', api.onDragMove)
    document.removeEventListener('mouseup', api.stopDrag)
    document.removeEventListener('touchmove', api.onDragMoveTouch)
    document.removeEventListener('touchend', api.stopDragTouch)
    // 捕获阶段注册的监听移除时必须传入 capture=true，否则卸载前未触发首次手势会残留监听
    document.removeEventListener('click', api.onFirstGesture, true)
    document.removeEventListener('touchstart', api.onFirstGesture, true)
    if (s.audio) {
      api.pauseAudioInternally()
      s.audio = null
    }
  })
  return {
    store, isFullPlayer, lyricsDockVisible,
    sleepActive, sleepMinutes, sleepRemainingLabel, sleepPresets,
    ...ui,
    ...resume, ...native, ...lyrics, ...settings, ...gestures, ...actions, ...engine
  }
}

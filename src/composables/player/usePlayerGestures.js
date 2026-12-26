// 交互手势：进度条点击/拖动、音量条拖动，以及由此派生的进度显示 computed。
import { ref, computed } from 'vue'

/**
 * 进度条与音量条拖拽
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function usePlayerGestures(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { onDragMove, onDragMoveTouch, onVolumeDrag, onVolumeDragEnd, onVolumeDragTouch, onVolumeDragTouchEnd, seekProgress, seekVolume, startDrag, startDragTouch, startVolumeDrag, startVolumeDragTouch, stopDrag, stopDragTouch, toggleMute, updateDrag })

  const progressRef = ref(null)
  const volumeRef = ref(null)
  // 拖动时的进度百分比（独立于 store.currentTime，避免 timeupdate 覆盖拖动位置）
  const dragPercent = ref(0)
  const isDragging = ref(false)

  const durationSec = computed(() => {
    if (!store.currentSong) return 0
    // 恢复出的歌曲可能缺少 duration 字符串，优先用元数据时长，避免渲染期 split 抛错。
    const raw = store.currentSong.duration
    if (typeof raw === 'string' && raw.includes(':')) {
      const parts = raw.split(':')
      const sec = parseInt(parts[0]) * 60 + parseInt(parts[1])
      if (Number.isFinite(sec) && sec > 0) return sec
    }
    return Number.isFinite(store.duration) && store.duration > 0 ? store.duration : 0
  })

  const progressPercent = computed(() => {
    if (durationSec.value === 0) return 0
    return (store.currentTime / durationSec.value) * 100
  })

  // 进度条显示值：拖动时用 dragPercent，否则用 progressPercent
  const displayPercent = computed(() => isDragging.value ? dragPercent.value : progressPercent.value)

  const playModeText = computed(() => {
    switch (store.playMode) {
      case 'sequence': return '顺序播放'
      case 'loop': return '单曲循环'
      case 'random': return '随机播放'
      default: return ''
    }
  })
  // 进度条点击跳转：点击位置转换为播放进度
  function seekProgress(e) {
    if (!progressRef.value || !durationSec.value || isDragging.value) return
    const rect = progressRef.value.getBoundingClientRect()
    const pct = (e.clientX - rect.left) / rect.width
    store.currentTime = pct * durationSec.value
    if (s.audio && s.audio.src) {
      s.audio.currentTime = store.currentTime
    }
  }

  // 进度条拖动：mousedown 时开始拖动，监听全局 mousemove/mouseup
  function startDrag(e) {
    if (!progressRef.value || !durationSec.value) return
    isDragging.value = true
    api.updateDrag(e)
    document.addEventListener('mousemove', api.onDragMove)
    document.addEventListener('mouseup', api.stopDrag)
  }

  // 手机端触摸拖动：touchstart 时开始拖动，监听全局 touchmove/touchend
  function startDragTouch(e) {
    if (!progressRef.value || !durationSec.value) return
    isDragging.value = true
    api.updateDrag(e.touches[0])
    document.addEventListener('touchmove', api.onDragMoveTouch, { passive: false })
    document.addEventListener('touchend', api.stopDragTouch)
  }

  function onDragMove(e) {
    if (!isDragging.value) return
    api.updateDrag(e)
  }

  function onDragMoveTouch(e) {
    if (!isDragging.value) return
    e.preventDefault()
    api.updateDrag(e.touches[0])
  }

  // 更新拖动位置：将鼠标/触摸位置转换为播放进度（仅更新拖动百分比，不立即跳转音频）
  function updateDrag(e) {
    if (!progressRef.value || !durationSec.value) return
    const rect = progressRef.value.getBoundingClientRect()
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    dragPercent.value = pct * 100
    store.currentTime = pct * durationSec.value
  }

  // 停止拖动：移除全局事件监听，并跳转音频到拖动位置
  function stopDrag() {
    isDragging.value = false
    if (s.audio && s.audio.src) {
      s.audio.currentTime = store.currentTime
    }
    document.removeEventListener('mousemove', api.onDragMove)
    document.removeEventListener('mouseup', api.stopDrag)
  }

  function stopDragTouch() {
    isDragging.value = false
    if (s.audio && s.audio.src) {
      s.audio.currentTime = store.currentTime
    }
    document.removeEventListener('touchmove', api.onDragMoveTouch)
    document.removeEventListener('touchend', api.stopDragTouch)
  }

  function seekVolume(e) {
    if (!volumeRef.value) return
    const rect = volumeRef.value.getBoundingClientRect()
    // 垂直音量条：从下往上计算（底部0，顶部1）
    const pct = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height))
    store.setVolume(pct)
  }

  // 音量条拖动
  let isVolumeDragging = false
  function onVolumeDrag(e) {
    if (!isVolumeDragging) return
    api.seekVolume(e)
  }
  function onVolumeDragEnd() {
    isVolumeDragging = false
    document.removeEventListener('mousemove', api.onVolumeDrag)
    document.removeEventListener('mouseup', api.onVolumeDragEnd)
  }
  function startVolumeDrag(e) {
    isVolumeDragging = true
    api.seekVolume(e)
    document.addEventListener('mousemove', api.onVolumeDrag)
    document.addEventListener('mouseup', api.onVolumeDragEnd)
  }
  function onVolumeDragTouch(e) {
    if (!isVolumeDragging) return
    e.preventDefault()
    api.seekVolume(e.touches[0])
  }
  function onVolumeDragTouchEnd() {
    isVolumeDragging = false
    document.removeEventListener('touchmove', api.onVolumeDragTouch)
    document.removeEventListener('touchend', api.onVolumeDragTouchEnd)
  }
  function startVolumeDragTouch(e) {
    isVolumeDragging = true
    api.seekVolume(e.touches[0])
    document.addEventListener('touchmove', api.onVolumeDragTouch, { passive: false })
    document.addEventListener('touchend', api.onVolumeDragTouchEnd)
  }

  function toggleMute() {
    store.setVolume(store.volume > 0 ? 0 : 0.7)
  }
  // 补齐 playModeText 导出，供模板播放模式按钮的 title 提示使用
  return { progressRef, volumeRef, isDragging, seekProgress, startDrag, startDragTouch, onDragMove, onDragMoveTouch, updateDrag, stopDrag, stopDragTouch, seekVolume, onVolumeDrag, onVolumeDragEnd, startVolumeDrag, onVolumeDragTouch, onVolumeDragTouchEnd, startVolumeDragTouch, toggleMute, durationSec, progressPercent, displayPercent, playModeText }
}

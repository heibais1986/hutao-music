// 播放器设置：音质档位、频谱样式/配色、睡眠定时、各类弹出菜单与外部点击关闭。
import { ref, computed } from 'vue'
import { getSongUrl } from '../../services/api'
import { setSleepTimer } from '../../utils/sleepTimer'
import { enableSpectrumGraph, setGraphVolume } from '../../utils/spectrum'

/**
 * 音质、频谱、睡眠与菜单偏好
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function usePlayerSettings(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { onDocClick, openPlayerSettings, selectSleepMinutes, setQuality, setSpectrumColor, setSpectrumStyle, toggleQualityMenu, toggleSleepMenu, toggleSpectrum, toggleVolumePopup })

  // 播放条频谱颜色，持久化到 localStorage
  const spectrumColor = ref(localStorage.getItem('playerSpectrumColor') || 'rainbow')
  // 播放条频谱样式：waveform=波形线条，circle=环形LED，持久化到 localStorage
  const spectrumStyle = ref(localStorage.getItem('playerSpectrumStyle') || 'waveform')
  // 颜色配置映射
  const COLOR_PRESETS = {
    rainbow: ['#22d3ee', '#38bdf8', '#818cf8', '#c084fc', '#f472b6', '#fb923c'],
    amber: ['#fbbf24', '#f59e0b', '#d97706', '#b45309', '#f97316', '#fb923c']
  }

  // 切换并保存播放条频谱开关状态
  function toggleSpectrum() {
    ui.showSpectrum.value = !ui.showSpectrum.value
    localStorage.setItem('playerSpectrum', ui.showSpectrum.value ? 'on' : 'off')
    // 开启频谱时若图尚未接入，在此点击手势内尝试激活（手势内创建 AudioContext 才不会被挂起）
    if (ui.showSpectrum.value && !s.graphEnabled) {
      const graph = enableSpectrumGraph()
      if (graph) {
        s.graphEnabled = true
        if (s.audio) s.audio.volume = 1
        setGraphVolume(store.volume)
      }
    }
  }

  // 切换并保存播放条频谱颜色
  function setSpectrumColor(color) {
    spectrumColor.value = color
    localStorage.setItem('playerSpectrumColor', color)
  }

  // 切换并保存播放条频谱样式
  function setSpectrumStyle(style) {
    spectrumStyle.value = style
    localStorage.setItem('playerSpectrumStyle', style)
  }
  // 音质档位：standard=标准 high=高音质 lossless=无损（本地持久化，切换时重新获取播放地址）
  const qualityOptions = [
    { value: 'standard', label: '标准' },
    { value: 'high', label: '高音质' },
    { value: 'lossless', label: '无损' }
  ]
  const showQualityMenu = ref(false)
  const qualityWrap = ref(null)
  // 音量弹出面板
  const showVolumePopup = ref(false)
  const volumeWrapRef = ref(null)
  // 睡眠定时菜单展开状态
  const showSleepMenu = ref(false)
  const sleepWrap = ref(null)
  // 全屏动作行里的第二份睡眠菜单入口：与右侧共用 showSleepMenu，外部点击关闭需同时认两个容器
  const sleepWrapFull = ref(null)

  // 全屏动作行的设置按钮：通知歌词页打开它的播放器设置面板（样式/频谱/睡眠等都在那里）
  function openPlayerSettings() {
    window.dispatchEvent(new CustomEvent('hutao-open-player-settings'))
  }

  function toggleVolumePopup() {
    showVolumePopup.value = !showVolumePopup.value
  }

  const qualityLabel = computed(() => {
    const o = qualityOptions.find(o => o.value === ui.quality.value)
    return o ? o.label : '标准'
  })

  // 菜单只展示当前歌曲实际可用的音质
  const menuOptions = computed(() => {
    return qualityOptions.filter(o => ui.availableQualities.value.includes(o.value))
  })

  function toggleQualityMenu() {
    showQualityMenu.value = !showQualityMenu.value
  }

  // 展开/收起睡眠定时菜单
  function toggleSleepMenu() {
    showSleepMenu.value = !showSleepMenu.value
  }

  // 选择定时时长：0 表示关闭；选完即收起菜单
  function selectSleepMinutes(minutes) {
    setSleepTimer(Number(minutes) || 0)
    showSleepMenu.value = false
  }

  // 点击音质/音量/睡眠菜单外部时关闭对应菜单
  function onDocClick(e) {
    if (qualityWrap.value && !qualityWrap.value.contains(e.target)) showQualityMenu.value = false
    if (volumeWrapRef.value && !volumeWrapRef.value.contains(e.target)) showVolumePopup.value = false
    const inSleep = (sleepWrap.value && sleepWrap.value.contains(e.target)) || (sleepWrapFull.value && sleepWrapFull.value.contains(e.target))
    if (!inSleep) showSleepMenu.value = false
  }

  // 切换音质：保存偏好，若正在播放则重新获取当前歌曲的对应音质地址并保持进度
  async function setQuality(q) {
    showQualityMenu.value = false
    if (q === ui.quality.value) return
    ui.quality.value = q
    localStorage.setItem('playQuality', q)
    const song = store.currentSong
    // 本地歌曲只有一个固定文件，无音质可切换
    if (song?.local) return
    if (song && s.audio && s.audio.src) {
      const t = s.audio.currentTime
      const wasPlaying = store.isPlaying
      const seq = s.loadSeq // 记录当前切歌世代，await 期间若发生切歌则世代变化
      const res = await getSongUrl(song, q)
      // 地址迟到时可能已切歌，丢弃结果，避免旧歌地址覆盖新歌
      if (seq !== s.loadSeq || store.currentSong?.id !== song.id) return
      const playUrl = res.directUrl || res.url
      if (playUrl) {
        // 与切歌一致：优先直链并登记代理回退；直链失败由 api.onAudioError 换回代理续播
        s.audio.src = playUrl
        s.fallbackProxyUrl = res.directUrl && res.url !== res.directUrl ? res.url : ''
        s.fallbackSeq = s.loadSeq
        // 先设 src 再取 currentTime：赋值后媒体重置，进度需元数据就绪才能恢复
        s.audio.addEventListener('loadedmetadata', () => {
          if (seq === s.loadSeq && t > 0) s.audio.currentTime = t
        }, { once: true })
        ui.downloadUrl.value = (res.directUrl && res.url) || playUrl
        // 切音质也要经过焦点门禁；等待或失败由统一播放入口同步状态。
        if (wasPlaying) api.playAudio()
      }
    }
  }
  return { spectrumColor, spectrumStyle, COLOR_PRESETS, toggleSpectrum, setSpectrumColor, setSpectrumStyle, qualityOptions, showQualityMenu, qualityWrap, showVolumePopup, volumeWrapRef, showSleepMenu, sleepWrap, sleepWrapFull, openPlayerSettings, toggleVolumePopup, qualityLabel, menuOptions, toggleQualityMenu, toggleSleepMenu, selectSleepMinutes, onDocClick, setQuality }
}

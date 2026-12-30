// 音频引擎：媒体元素、播放/暂停、取址与切歌、错误回退/断线重连、下一首预取、store 监听。
// 由 usePlayerController 组装；跨模块调用一律走 rt.api，避免与原生桥/续播模块循环 import。
import { watch } from 'vue'
import { getFavorites } from '../../utils/storage'
import { getSongUrl, getLyrics, toAbsolute } from '../../services/api'
import { resolveLocalPlayUrl } from '../../utils/localMusic'
import { cloudAudioFor, resolveCloudAudioUrl, ensureAudioCached } from '../../services/audioCache'
import { prefetchNextAudio, getCachedAudioEntry, releaseUsedCache } from '../../services/nextSongCache'
import { initAudioGraph, enableSpectrumGraph, setGraphVolume, resumeAudio, setSpectrumActive, isGraphActive } from '../../utils/spectrum'
import { nativeSetPlaybackActive, nativeIsOtherAppPlaying, nativeStartResumeWatch, nativeStopResumeWatch, isNativeApp, isNativePlatform, isStartupPauseRecoverable } from '../../utils/nativeMedia'

/**
 * 音频引擎
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function useAudioEngine(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { applyAvailableQualities, clearEngineTimers, getNextSong, initAudio, isMediaPlaying, loadSong, onAudioError, onAudioPause, onAudioPlay, onEnded, onFirstGesture, pauseAudioInternally, playAudio, playAudioDirectly, prefetchNextUrl, retryStreamAfterError, showPlayFailed, spectrumWanted, takePrefetchedUrl, toProxyFallback })

  let playFailedTimer = null
  // 清理音频引擎持有的定时器：供 index.js 卸载时调用，避免回调引用已销毁组件
  function clearEngineTimers() {
    if (playFailedTimer) { clearTimeout(playFailedTimer); playFailedTimer = null }
    if (streamRetryTimer) { clearTimeout(streamRetryTimer); streamRetryTimer = null }
  }
  // 区分用户主动暂停与电话/其他应用触发的音频暂停；程序主动 pause 产生的事件不能误判为中断
  let intentionalPausePending = false

  // 拿不到真实音频时：提示"无法获取"，2 秒后自动跳下一首
  function showPlayFailed() {
    if (playFailedTimer) clearTimeout(playFailedTimer)
    store.isPlaying = false
    // 播放地址失效不是可自动恢复的焦点中断，清掉续播标记避免失败后反复抢焦点
    api.clearInterruptionResume()
    ui.playFailedToast.value = true
    // 趁这 2 秒把下一首的地址与音频预取起来：跳过时能立刻接上，
    // 不会「跳过去又再等一次取址」造成二次静默
    api.prefetchNextUrl()
    playFailedTimer = setTimeout(() => {
      ui.playFailedToast.value = false
      if (store.currentSong) store.playNext()
    }, 2000)
  }

  // 播放中断线后的重连预算：连续失败几次就放弃重连，改判「无法获取」并跳下一首。
  // 只统计「同一首歌播放过程中连接被切断」的次数，换歌时清零。
  const STREAM_RETRY_DELAYS = [600, 1500, 3000]
  // 上限直接取间隔表长度：以后加档位时不用再同步改第二个常量
  const STREAM_MAX_RETRIES = STREAM_RETRY_DELAYS.length
  let streamRetryAttempt = 0
  // 本轮重连的续播起点：续播后 s.audio.currentTime 会直接回到旧位置（如 30s），
  // 只有相对这个起点又播了 10s 以上，才说明这一轮重连真的成功了
  let streamRetryResumeAt = 0
  let streamRetryTimer = null
  // 当前播放用的是服务器副本：副本读取失败时先退回原解析链重播，而不是直接跳下一首
  let cloudRetryPending = false

  // 给 https 直链生成代理回退地址（与后端 /api/proxy/audio 包装逻辑一致）；非 https 返回空
  function toProxyFallback(u) {
    if (!u || !u.startsWith('https://')) return ''
    return toAbsolute(`/api/proxy/audio?url=${encodeURIComponent(u)}`)
  }

  // 直链播放失败（域名挂了/链接过期/无 CORS/Referer 防盗链被拒）时自动回退代理重试一次，
  // 代理也失败才提示"无法播放"并跳下一首——直连负责快，代理负责稳
  function onAudioError() {
    if (!s.audio || s.fallbackSeq !== s.loadSeq) return
    const code = s.audio.error ? s.audio.error.code : 0
    // 0=无错误 1=主动 abort（切歌拆台 removeAttribute+load 触发），均忽略
    if (code === 1 || code === 0) return
    if (cloudRetryPending) {
      cloudRetryPending = false
      const song = store.currentSong
      if (song) {
        // 副本不可用（对象被清理/后端切换）：按原解析链重播，并强制重新固化一份副本
        const t = store.currentTime
        api.loadSong(song, { resumeTime: t, autoplay: true, forceRefresh: true })
        ensureAudioCached(song, ui.quality.value, true)
        return
      }
    }
    // 已经播出一段后才报错 = 连接中途断开（网络抖动 / 直链过期），
    // 先重新取址在原位置续播，不要直接判「无法获取」把正在听的歌跳掉。
    // 单曲电台连播时最容易撞上这条：官方接口从 Worker 出口常 8s 超时、
    // 第三方解析线路又随时会挂，一断就跳歌会让人以为电台坏了。
    if (s.audio.currentTime > 0.5 && streamRetryAttempt < STREAM_MAX_RETRIES) {
      // 只有相对本轮续播起点确实又播了 10s 以上，才说明上一轮重连成功，重置预算；
      // 不能直接用 currentTime > 10 判断——续播会把 currentTime 直接拉回旧位置，
      // 长歌每次断线都会被误判成「刚正常播了很久」，预算永远清零、重连上限失效
      if (s.audio.currentTime > 10 && s.audio.currentTime - streamRetryResumeAt > 10) streamRetryAttempt = 0
      api.retryStreamAfterError()
      return
    }
    if (!s.fallbackProxyUrl) {
      api.showPlayFailed()
      return
    }
    const proxy = s.fallbackProxyUrl
    s.fallbackProxyUrl = '' // 只回退一次
    const t = store.currentTime
    const seq = s.loadSeq
    s.audio.src = proxy
    ui.downloadUrl.value = proxy // 直链已不可用，下载也改用代理通道
    // 代理响应可能已缓存整曲或支持 Range，元数据就绪后续播断点
    s.audio.addEventListener('loadedmetadata', () => {
      if (seq === s.loadSeq && t > 0) s.audio.currentTime = t
    }, { once: true })
    // 回退地址同样先确认音频焦点，避免网络恢复时与通话/其他播放器抢声音。
    api.playAudio()
  }

  // 连接断开后的重连续播：重新向后端取一份地址（直链多半已经失效），
  // 并在原来的秒数继续播。重试期间不弹「无法获取」提示，
  // 连续失败到上限才交给 api.showPlayFailed 跳下一首。
  // 重试间隔按已重试次数从 STREAM_RETRY_DELAYS 递增取用。
  function retryStreamAfterError() {
    const song = store.currentSong
    if (!song) {
      api.showPlayFailed()
      return
    }
    const delay = STREAM_RETRY_DELAYS[Math.min(streamRetryAttempt, STREAM_RETRY_DELAYS.length - 1)]
    streamRetryAttempt++
    if (streamRetryTimer) clearTimeout(streamRetryTimer)
    streamRetryTimer = setTimeout(() => {
      streamRetryTimer = null
      // 重试期间可能已切歌或用户暂停，状态对不上就不再动播放器
      if (!store.currentSong || store.currentSong.id !== song.id) return
      if (!store.isPlaying) return
      // 记录本轮续播起点，供 api.onAudioError 区分「续播回到旧位置」与「重连后又真的播了一段」
      streamRetryResumeAt = store.currentTime
      // 重新取址：forceRefresh 跳过失效直链与预取缓存，从原位置续播；
      // resolveRetries 传 0：重试预算由 STREAM_MAX_RETRIES 统一管，避免与取址层的重试相乘
      api.loadSong(song, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true, resolveRetries: 0 })
    }, delay)
  }

  function initAudio() {
    s.audio = new Audio()
    // 1.0.8：网页版浏览器里频谱经 AudioContext 分析，跨域媒体不带 CORS 头会静音，
    // 声明匿名 CORS 让网易/QQ 等带 ACAO:* 的 CDN 直连也有频谱数据。
    // App 内不设置：spectrum.js 的 IS_WEBVIEW 逻辑在 App 中恒不接管 WebAudio（频谱走
    // 模拟数据），crossOrigin 没有任何收益；反而会拦掉不带跨域响应头的 CDN——
    // 实测咪咕 freetyst CDN 因此整源无法播放（媒体加载被浏览器 CORS 策略拦截）。
    // App 内各平台 CDN 直连一律放行，保证一定有声音。
    // 注意：这里按「是否在原生容器里」判断，不能用 isNativeApp()（那是「有没有 Android
    // 通知栏插件」）：iOS 没有那个插件，但同样是原生容器，同样不能开 crossOrigin，
    // 否则 iOS 上咪咕这类不带 CORS 头的 CDN 同样整源播不了。
    if (!isNativePlatform()) s.audio.crossOrigin = 'anonymous'
    // 默认不接管 Web Audio：先按原生 s.audio 直出（s.audio.volume 控音量），保证一定有声音。
    // 仅当用户开启频谱且首次手势成功激活图时才切换为 GainNode 控音（见 api.onFirstGesture / enableSpectrumGraph）
    initAudioGraph(s.audio)
    s.audio.volume = store.volume
    setGraphVolume(store.volume)
    setSpectrumActive(store.isPlaying)
    s.audio.addEventListener('timeupdate', api.updateLyrics)
    s.audio.addEventListener('play', api.onAudioPlay)
    s.audio.addEventListener('pause', api.onAudioPause)
    s.audio.addEventListener('ended', api.onEnded)
    s.audio.addEventListener('error', api.onAudioError)
    s.audio.addEventListener('loadedmetadata', () => {
      store.duration = s.audio.duration
    })
    // 后台回来时若状态是播放中但音频暂停/失效，自动恢复或重新取址。
    document.addEventListener('visibilitychange', api.onVisibilityChange)
    // App 从电话/其他应用返回时，部分 WebView 只触发 focus/pageshow，不触发 visibilitychange
    window.addEventListener('focus', api.onWindowFocus)
    window.addEventListener('pageshow', api.onWindowFocus)
    // pagehide/beforeunload 覆盖 WebView 重载、页面跳转等 visibilitychange 不一定触发的场景。
    window.addEventListener('pagehide', api.saveProgressOnHide)
    window.addEventListener('beforeunload', api.saveProgressOnHide)
    window.addEventListener('online', api.onNetworkOnline)
  }

  // 是否希望显示频谱：播放条频谱开关 或 歌词页环形频谱 任一开启都视为需要频谱
  function spectrumWanted() {
    return ui.showSpectrum.value || localStorage.getItem('lyricsSpectrum') !== 'off'
  }
  function onFirstGesture() {
    if (!s.graphEnabled && api.spectrumWanted()) {
      const graph = enableSpectrumGraph()
      if (graph) {
        s.graphEnabled = true
        // 图接管后音量走 GainNode，原生 volume 置 1 避免双重衰减
        if (s.audio) s.audio.volume = 1
        setGraphVolume(store.volume)
      }
    }
    resumeAudio()
  }

  // 程序主动暂停音频：pause 事件异步派发，用短时标记抵消；清空 src 时若事件未派发也会自动复位
  function pauseAudioInternally() {
    if (!s.audio || s.audio.paused) return
    intentionalPausePending = true
    s.audio.pause()
    setTimeout(() => { intentionalPausePending = false }, 0)
  }

  // 媒体元素此刻是否真的在出声。通知栏按钮的图标来自推送状态，可能在焦点交接的
  // 几十毫秒内与 s.audio 元素不一致；播控命令必须以媒体真实状态为准，否则一次点击
  // 会被当成第二次切换，表现为「点播放响一下就停」。
  function isMediaPlaying() {
    return !!(s.audio && s.audio.src && !s.audio.paused && !s.audio.ended && !s.audio.error)
  }

  // 处理播放类播控命令（原生通知栏/锁屏/线控 与 浏览器媒体会话共用）：
  /**
   * 显式播放的兜底发声入口：不等待原生音频焦点的回包，直接让媒体元素起播。
   *
   * 为什么需要这条「不依赖原生回包」的路径：
   * App 长时间待在后台时，Android WebView 里的 JS 定时器会被 Chromium 冻结
   * （原生 eval 进来的任务照常执行，但 setTimeout/setInterval 不再触发），
   * 原生插件的调用回包也要靠同一套调度才能送达。此时 api.playAudio() 会永远卡在
   * `await nativeSetPlaybackActive(true)` 上——既等不到回包，也等不到 settleWith
   * 里那个基于定时器的超时兜底，媒体元素一次 play() 都没被调用。
   * 症状就是「通知栏按播放没反应，必须切回 App 才继续播」。
   *
   * 安全性：真正的守门人仍是系统——媒体元素起播时 Chromium 自己会向系统申请音频焦点；
   * 若此刻有来电/其他应用占着焦点，系统会挡住（而不是夺走）焦点，声音出不来，
   * 随后照常派发 pause 事件，仍走既有的中断续播链路，不会抢别人的声音。
   *
   * @returns playing | failed | cancelled | interrupted
   */
  async function playAudioDirectly() {
    if (!s.audio) return 'failed'
    const seq = s.loadSeq
    // 原生焦点申请并行发起：只用于让原生侧知道「用户要播」并维护保活与焦点簿记，
    // 这里不等待结果——等待正是后台久置时卡死的根源。
    try {
      nativeSetPlaybackActive(true)
    } catch {
      // 原生调用同步抛错（如插件方法缺失）不影响网页侧起播
    }
    // 等待期间用户可能已暂停或切歌，不能再把旧请求恢复出声
    if (seq !== s.loadSeq || (!store.isPlaying && !s.resumeAfterInterruption)) return 'cancelled'
    try {
      await s.audio.play()
      return 'playing'
    } catch (e) {
      // AbortError：play() 被随后的 pause()/load() 打断，不是地址问题
      return e && e.name === 'AbortError' ? 'interrupted' : 'failed'
    }
  }

  // 所有发声入口统一先申请原生焦点；延迟获焦时只等待回调，绝不反复 play 抢占其他应用。
  // 返回 playing/waiting/focus-denied/failed/interrupted/stale/cancelled，供加载与续播路径区分处理。
  // interrupted：play() 被随后的 pause()/load() 打断，不是播放地址有问题，调用方不应据此重新取址。
  async function playAudio() {
    if (!s.audio) return 'failed'
    const seq = s.loadSeq
    if (isNativeApp()) {
      const focusSeq = ++s.nativeFocusRequestSeq
      const focus = await nativeSetPlaybackActive(true)
      if (seq !== s.loadSeq || focusSeq !== s.nativeFocusRequestSeq) return 'stale'
      console.log('[hutao] 焦点结果 granted=' + !!focus.granted + ' delayed=' + !!focus.delayed)
      if (!focus.granted) {
        s.nativeAudioFocusGranted = false
        // 【修复】系统拒绝焦点时不再直接清掉续播意图。
        // 原实现调用 api.clearInterruptionResume()，把续播意图连同原生看门狗一起拆掉，
        // 此后再没有任何东西会触发续播 —— 表现为「被其他 app 打断后就再也恢复不了，
        // 只能手动点播放」。Android 16 上系统拒绝（而不是延迟授予）焦点的概率更高，
        // 一旦拒绝就彻底断链是这里最主要的死路。
        // 现在：续播场景下保留意图并继续等待，看门狗会在对方静默后再次唤醒本流程；
        // 只有用户主动操作（暂停/切歌）才允许清除意图。
        const resumePending = s.resumeAfterInterruption
        if (!focus.delayed && !resumePending) {
          api.clearInterruptionResume()
          if (store.isPlaying) store.isPlaying = false
          api.pushNativeState()
          return 'focus-denied'
        }
        if (!focus.delayed) {
          console.log('[hutao] 焦点被拒但处于续播场景，保留续播意图并等待看门狗')
          api.startResumePolling()
          nativeStartResumeWatch()
        }
        // 延迟获焦（或被拒但仍在等待）：系统说「稍后给焦点」。
        // 若正处于自动续播场景，必须挂上兜底重试——对方若一直不放弃焦点，
        // 系统的 AUDIOFOCUS_GAIN 回调就永远不来，等待会变成死路。
        // 这里统一在 api.playAudio 内部收口：本函数既可能被续播流程直接调用，
        // 也可能被 store.isPlaying 的监听器调用，两条路径都要能兜住。
        // 【1.7.2】手动点播放遇到延迟获焦同样要挂重试：原生侧在「对方已静默」时
        // 会丢弃陈旧的延迟请求重新申请，网页这边必须再问一次才能拿到 GRANTED。
        s.waitingForFocus = true
        api.scheduleResumeWaitRetry()
        return 'waiting'
      }
      s.nativeAudioFocusGranted = true
      // 焦点已到手：不再需要「等焦点」的兜底重试
      s.waitingForFocus = false
    }
    // 等待焦点期间用户可能已暂停或切歌，不能再把旧请求恢复出声。
    if (seq !== s.loadSeq || (!store.isPlaying && !s.resumeAfterInterruption)) return 'cancelled'
    try {
      await s.audio.play()
      return 'playing'
    } catch (e) {
      // 【修复】AbortError 表示 play() 被随后的 pause()/load() 打断（起播瞬间被其他应用
      // 或焦点交接暂停），播放地址本身没有问题。原实现一律当成 failed，调用方会把
      // isPlaying 置回 false 并重新取址重载；而 play() 的 rejected 回调先于 pause 事件到达，
      // 等真正的 pause 事件到来时已「不想播放」，中断就这样被丢弃。
      // 这里单独标记为 interrupted，交给随后的 pause 事件走中断续播。
      return e && e.name === 'AbortError' ? 'interrupted' : 'failed'
    }
  }

  // 音频真正开始播放：以媒体元素为准纠正 UI，并确认自动续播已经稳定成功
  function onAudioPlay() {
    if (!s.audio || !store.currentSong || s.audio.ended) return
    // 【修复】play 事件是异步派发的：play() 之后紧跟 pause()（快速点暂停、切歌拆台）时它仍会
    // 补发，而此时媒体其实已经暂停。照常处理会把 isPlaying 置回 true，等于把刚做的暂停重新
    // 拉起播放，这种过期事件直接忽略。
    if (s.audio.paused) return
    // 媒体确实起播：此前「程序主动暂停」的一次性抵消标记已无意义，立即复位。
    // 该标记原本只靠随后的 pause 事件或 setTimeout(0) 复位；切歌时 pause 事件可能被 load()
    // 取消，而后台 WebView 的定时器又被节流，标记会长时间残留，把之后真实的中断 pause 事件
    // 当成主动暂停吞掉，表现为被打断后不自动续播。
    intentionalPausePending = false
    if (!store.isPlaying) store.isPlaying = true
    // 媒体确实起播：等焦点的兜底重试使命完成
    s.waitingForFocus = false
    // 媒体确实起播：原生看门狗的使命（等待打断方结束）已经完成，立刻停掉。
    // 不能等下面的 800ms 稳定期——后台时该定时器会被 Chromium 节流到秒级甚至分钟级，
    // 看门狗会在这段时间里反复向网页派发恢复指令，白白消耗 IPC 与电量。
    // 续播意图本身仍由下面的稳定期负责清除（避免刚恢复就再次被打断时过早判定成功）。
    if (s.resumeAfterInterruption && isNativeApp()) nativeStopResumeWatch()
    if (s.resumeAfterInterruption && !s.resumeStableTimer) {
      // 焦点刚恢复时 play 可能立刻再次被打断，延迟确认，避免过早清除重试标记
      s.resumeStableTimer = setTimeout(() => {
        s.resumeStableTimer = null
        if (s.audio && !s.audio.paused && !s.audio.ended && store.currentSong) {
          api.clearInterruptionResume()
          store.isPlaying = true
          store.persistPlayback()
          api.pushNativeState()
        }
      }, 800)
    }
    api.pushNativeState()
  }

  // 电话/其他应用夺走音频焦点时，WebView 会暂停媒体元素但未必修改 Pinia 状态。
  // 这里监听真实 pause 事件，立即把 UI 和 Android 通知改为暂停，并保留断点等待自动续播。
  function onAudioPause() {
    if (!s.audio) return
    if (intentionalPausePending) {
      intentionalPausePending = false
      return
    }
    // 显式播放后极短时间内被暂停：先当作焦点交接处理，确认系统里没有别的播放器
    // 或通话后无痕重试一次。耳机断开会先清掉保护窗口，不会被这里救回来。
    const recoverable = (otherPlaying) => isStartupPauseRecoverable({
      now: Date.now(), until: s.explicitPlayUntil,
      interruptionPending: s.resumeAfterInterruption, wantsPlay: store.isPlaying,
      ended: !!s.audio.ended, error: !!s.audio.error, otherPlaying
    })
    if (!s.explicitPlayRetried && recoverable(false)) {
      s.explicitPlayRetried = true
      nativeIsOtherAppPlaying().then(other => {
        // 【修复】不满足重试条件（多半是确有其他应用在出声）时是真实打断，不能直接返回。
        // 原实现到此就结束：既不保存续播意图也不启动看门狗，媒体已停而界面仍显示播放中，
        // 对方结束后不会自动续播，通知栏按钮再点一次也只是把它翻成暂停。
        if (!recoverable(!!(other && other.playing))) {
          s.explicitPlayUntil = 0
          api.handleInterruptedPause()
          return
        }
        s.explicitPlayUntil = 0
        const seq = s.loadSeq
        api.playAudio().then(status => {
          if (seq === s.loadSeq && status === 'playing') api.pushNativeState()
        })
      })
      return
    }
    s.explicitPlayUntil = 0
    api.handleInterruptedPause()
  }

  function onEnded() {
    // 自然结束不是焦点中断，先清掉续播任务，避免 ended 后又被自动拉回播放
    api.clearInterruptionResume()
    // 单曲循环只重置进度；其他模式先明确通知系统“已结束”，再决定是否自动切下一首。
    // 不能只依赖 isPlaying：自然结束时它可能仍为 true，必须结合 s.audio.ended 推送停止态。
    store.currentTime = store.duration
    if (store.playMode === 'loop') {
      s.audio.currentTime = 0
      store.isPlaying = true
      api.pushNativeState()
      // 单曲循环重新发声也必须服从焦点门禁；失败时由统一入口把 UI 拉回暂停。
      api.playAudio().then(status => {
        if (status === 'failed') store.isPlaying = false
      })
    } else {
      store.isPlaying = false
      api.pushNativeState()
      store.persistPlayback()
      // 单曲循环由 loop 模式负责；顺序/随机列表只有一首时自然结束应停止，不能把同一首当“下一首”
      if (store.playlist.length > 1) store.playNext()
    }
  }

  // 预取下一首播放地址：后台切歌时不发起网络请求，直接秒切，规避手机浏览器后台 JS 冻结
  // 同时缓存代理地址与直链：直链负责秒开，代理负责兜底。
  // CDN 直链带时效签名，缓存超过 5 分钟视为过期，播放时重新取址，避免长时间后台后下一首也放不出。
  // 缓存按音质隔离：用户中途切了音质，旧音质的地址不能拿来播。
  const NEXT_URL_TTL = 5 * 60 * 1000
  const nextUrlCache = { id: null, quality: '', url: '', directUrl: '', availableQualities: null, cachedAt: 0 }

  // 取走后台预取好的播放地址：歌曲对得上、音质一致、且未过期才作数。
  // 命中后缓存作废，避免下一轮又拿到同一份已经过期的地址。
  // @param song 要播的歌曲
  // @returns {object|null} { url, directUrl, ui.availableQualities }；未命中返回 null
  function takePrefetchedUrl(song) {
    if (!song || nextUrlCache.id !== song.id) return null
    if (nextUrlCache.quality !== ui.quality.value) return null
    if (!nextUrlCache.url || Date.now() - nextUrlCache.cachedAt >= NEXT_URL_TTL) return null
    const hit = {
      url: nextUrlCache.url,
      directUrl: nextUrlCache.directUrl,
      availableQualities: nextUrlCache.availableQualities
    }
    nextUrlCache.id = null
    nextUrlCache.quality = ''
    nextUrlCache.url = ''
    nextUrlCache.directUrl = ''
    nextUrlCache.availableQualities = null
    nextUrlCache.cachedAt = 0
    return hit
  }

  function getNextSong() {
    // 下一首是哪首由 store 统一预览：随机模式下就是洗牌队列的队首，
    // 预取的歌和实际切到的歌一致（原先预取和切歌各自随机取，几乎永远预取不中）
    return store.peekNextSong()
  }

  // 预取序号：每次触发预取递增，旧预取返回时序号对不上就丢弃结果，
  // 避免「失败提示 2 秒内自动跳歌」与「起播后常规预取」并发时互相覆盖 nextUrlCache
  let prefetchSeq = 0

  // 起播后后台预取下一首：先准备播放地址（供切歌时无网络请求地解析），再把整曲音频缓存为 blob。
  async function prefetchNextUrl() {
    // 每次调用都推进序号：此前在途的旧预取（队列已变/被新预取取代）结果作废
    const seq = ++prefetchSeq
    const next = api.getNextSong()
    if (!next || next.id === store.currentSong?.id) return
    // 固定本次预取的音质档位：取址与写缓存必须用同一档，避免 await 期间用户切档后缓存混档
    const q = ui.quality.value
    // 本地歌曲播放时直接解析文件/blob，无需网络预取
    if (next.local) return

    if (next.audioUrl || next.sourceUrl) {
      // 自带直链的歌曲（抖音/汽水）无法通过后端刷新，跳过地址预取，但仍可整曲预缓存。
      prefetchNextAudio(next, q)
      return
    }
    // 地址缓存有效时直接复用；prefetchNextAudio 内部按 id+音质去重，不会重复下载整曲。
    if (nextUrlCache.id === next.id && nextUrlCache.quality === q
        && Date.now() - nextUrlCache.cachedAt < NEXT_URL_TTL && nextUrlCache.url) {
      prefetchNextAudio(next, q, {
        url: nextUrlCache.url,
        directUrl: nextUrlCache.directUrl
      }, nextUrlCache.availableQualities)
      return
    }
    try {
      // 一并探测可用音质：切歌时直接复用这份结果，省掉切歌瞬间的一次探测往返。
      const res = await getSongUrl(next, q, true)
      // 返回时复核：序号已更新（有更新的预取）或下一首已换人（电台续拉/跳歌）→ 旧结果作废
      if (seq !== prefetchSeq || api.getNextSong()?.id !== next.id) return
      // 只在成功时同时写 id 与 url：失败时若单独清 url 会把上一轮有效缓存作废（原实现的笔误）
      if (res.url) {
        nextUrlCache.id = next.id
        nextUrlCache.quality = q
        nextUrlCache.url = res.url
        nextUrlCache.directUrl = res.directUrl || ''
        nextUrlCache.availableQualities = res.availableQualities || null
        nextUrlCache.cachedAt = Date.now()
      }
    } catch { /* 预取失败不影响正常播放 */ }
    if (seq !== prefetchSeq) return
    // 地址预取完成后立刻用同一份地址后台下载音频，省去再次解析的往返。
    if (nextUrlCache.id === next.id && nextUrlCache.quality === q) {
      prefetchNextAudio(next, q, {
        url: nextUrlCache.url,
        directUrl: nextUrlCache.directUrl
      }, nextUrlCache.availableQualities)
    }
  }

  // 网页版本地歌曲的 blob 地址：切歌时回收上一个，避免内存堆积
  let localBlobUrl = ''

  // 同步可用音质列表，并把当前音质档位对齐到实际可用档（只改状态，不发请求）。
  // 整曲 blob / 后台预取地址都是「按请求时的档位取好、服务端不支持已自动回落」的结果，
  // 命中它们时直接播即可，但菜单与 ui.quality.value 必须跟着降到实际可用档，
  // 否则会出现「标着无损、播的是标准」的错位，且下次切歌仍按不可用档位缓存。
  // @param list 可用音质档位列表；为空时不改动
  // @returns {boolean} 是否因当前档位不可用而改了 ui.quality.value（调用方若手里是未取好的地址，需按新档重取）
  function applyAvailableQualities(list) {
    if (!list?.length) return false
    ui.availableQualities.value = list
    if (list.includes(ui.quality.value)) return false
    const prefer = ['lossless', 'high', 'standard'].find(q => list.includes(q))
    if (!prefer || prefer === ui.quality.value) return false
    ui.quality.value = prefer
    return true
  }

  // 加载/重建当前歌曲的音频源。
  // resumeTime：后台恢复或失败重试时续播的秒数；autoplay：是否立即出声；
  // forceRefresh：忽略自带直链/预取缓存，重新向后端取址，解决长时间后台后 CDN 签名过期；
  // resolveRetries：单次取址失败后的重试次数（默认 1；断线重连路径传 0，避免与重连预算相乘）。
  async function loadSong(song, { resumeTime = 0, autoplay = true, forceRefresh = false, resolveRetries = 1 } = {}) {
    if (!s.audio) return
    const seq = ++s.loadSeq
    if (playFailedTimer) { clearTimeout(playFailedTimer); playFailedTimer = null }
    ui.playFailedToast.value = false
    store.showLyricsPanel = false
    store.rawLyrics = ''
    store.rawTransLyrics = ''
    store.currentLyricIndex = -1
    ui.downloadUrl.value = ''
    // 先停掉旧音频并清空 src，中断旧歌缓冲，避免恢复/暂停后再播时把旧歌播出来。
    api.pauseAudioInternally()
    s.audio.removeAttribute('src')
    s.audio.load()
    // 旧歌的预缓存 blob 到这里才真正没人用了（媒体元素已换源），此时回收它的内存。
    // 提前回收会让正在播的那份 blob 失效，表现为「歌播到一半突然停住」。
    releaseUsedCache()
    if (localBlobUrl) {
      URL.revokeObjectURL(localBlobUrl)
      localBlobUrl = ''
    }
    s.fallbackProxyUrl = ''
    s.fallbackSeq = 0
    cloudRetryPending = false
    store.currentTime = resumeTime
    store.duration = 0
    if (!song) {
      store.isPlaying = false
      store.persistPlayback()
      return
    }

    getFavorites().then(list => {
      // 读写共享的 ui.isFav，避免拆分后引用不到 usePlayerActions 的局部变量
      if (store.currentSong?.id === song.id) ui.isFav.value = list.some(s => s.id === song.id)
    }).catch(() => {})

    let url = ''
    let direct = ''

    if (song.local) {
      // 本地歌曲：解析磁盘文件（APK）或 IndexedDB blob（网页）地址直接播，不依赖网络取址。
      // forceRefresh 对本地歌同样适用——重新解析一次即可，文件不存在才判失败。
      const localUrl = await resolveLocalPlayUrl(song)
      if (seq !== s.loadSeq) return
      if (!localUrl) {
        api.showPlayFailed()
        return
      }
      url = localUrl
      // 网页版 blob 地址用完要回收，避免长时间使用后内存堆积
      if (localUrl.startsWith('blob:')) localBlobUrl = localUrl
      ui.availableQualities.value = ['standard']
    } else {
      const embedded = toAbsolute(song.audioUrl || song.sourceUrl || '')
      const cloud = cloudAudioFor(song, ui.quality.value)

      // 1) 下一首整曲预缓存命中：直接用本地 blob 播放，跳过 CDN 解析与缓冲。
      //    电台连播时下一首几乎都会命中这份缓存。原实现是「先解析地址、再被 blob 覆盖」，
      //    白等一次网络往返（Worker 出口的网易云官方接口常 8s 超时），
      //    表现为「切歌后长时间没声音、然后才突然响起」。
      const cached = !forceRefresh ? getCachedAudioEntry(song, ui.quality.value) : null
      if (cached) {
        url = cached.blobUrl
        direct = ''
        // 只同步菜单与档位：blob 已按原档位下载好，不额外取址
        api.applyAvailableQualities(cached.availableQualities)
      } else if (cloud && !forceRefresh) {
        // 已固化到服务器：现签短时链接后加载副本，不再解析会失效的第三方直链。
        // 播放、拖动进度（Range）、下载都由这份副本承担。
        url = await resolveCloudAudioUrl(cloud)
        if (seq !== s.loadSeq) return
        direct = ''
        cloudRetryPending = true
        // 副本只对应固化时的那一档音质，切换到其它档位会重新走解析链并按需再固化
        ui.availableQualities.value = [ui.quality.value]
      } else if (!forceRefresh && embedded) {
        // 歌曲自带直链（抖音/汽水等）：沿用，保持秒开
        url = embedded
      } else {
        // 2) 后台预取的播放地址：命中且未过期就直接用，切歌时不必再等一次取址往返
        const pre = !forceRefresh ? api.takePrefetchedUrl(song) : null
        if (pre) {
          url = pre.url
          direct = pre.directUrl
          // 只同步菜单与档位：地址已按原档位取好，不额外取址
          api.applyAvailableQualities(pre.availableQualities)
        } else {
          // 3) 现场取址：恢复/重试时优先重新取址（直链可能已过期），重试次数跟随调用方预算
          const res = await getSongUrl(song, ui.quality.value, true, resolveRetries)
          if (seq !== s.loadSeq) return
          // 当前档位取不到时按可用档降级，并用新档位重取一次地址
          if (api.applyAvailableQualities(res.availableQualities || ['standard'])) {
            const r2 = await getSongUrl(song, ui.quality.value, false, resolveRetries)
            if (seq !== s.loadSeq) return
            url = r2.url
            direct = r2.directUrl
          } else {
            url = res.url
            direct = res.directUrl
          }
        }
        // 后端暂时取不到时，自带直链仍可能有效，作为兜底而不是直接判失败。
        if (!url && embedded) url = embedded
      }
      if (!cloud && url && !direct && url.startsWith('https://') && !url.includes('/api/proxy/')) {
        // 后端未提供 directUrl 但地址本身是 https 跨域直链：包装同源代理作回退。
        direct = url
        url = api.toProxyFallback(url)
      }
    }
    if (seq !== s.loadSeq) return
    if (!url) {
      api.showPlayFailed()
      return
    }

    api.pauseAudioInternally()
    const playUrl = direct || url
    s.fallbackProxyUrl = direct && url !== direct ? url : ''
    s.fallbackSeq = seq
    s.audio.src = playUrl
    // 续播必须等元数据就绪后再 seek，否则 currentTime 会被媒体重置冲掉。
    if (resumeTime > 0) {
      s.audio.addEventListener('loadedmetadata', () => {
        if (seq !== s.loadSeq) return
        const d = s.audio.duration
        const target = Number.isFinite(d) && d > 0 ? Math.min(resumeTime, Math.max(0, d - 0.25)) : resumeTime
        try { s.audio.currentTime = target } catch { /* 个别流不支持 seek，忽略 */ }
        store.currentTime = s.audio.currentTime
      }, { once: true })
    }
    resumeAudio()
    setSpectrumActive(autoplay)
    // 本地歌曲已在「我的-本地音乐」，不再显示下载按钮
    ui.downloadUrl.value = song.local ? '' : ((direct && url) || playUrl)
    if (autoplay) {
      store.isPlaying = true
      const status = await api.playAudio()
      // 播放被拒绝/失败时把状态置回暂停；若正处于中断续播，保留标记交给焦点恢复重试。
      if (seq === s.loadSeq && status === 'failed') {
        store.isPlaying = false
        if (s.resumeAfterInterruption) api.scheduleInterruptionResume()
      }
    } else {
      store.isPlaying = false
    }
    store.persistPlayback()
    // 每次起播都刷新「下一首」的地址预取与整曲预缓存；切到别的歌后旧缓存会在命中校验时被淘汰。
    api.prefetchNextUrl()

    // 设备媒体库的歌曲没有平台来源（id 形如 media:123），线上查不到歌词，直接跳过这次请求
    const lrc = song.source === 'device' ? { lyrics: '', transLyrics: '' } : await getLyrics(song)
    if (seq !== s.loadSeq) return
    if (lrc) {
      store.rawLyrics = lrc.lyrics || ''
      store.rawTransLyrics = lrc.transLyrics || ''
    }
  }

  watch(() => store.currentSong, (song) => {
    // 用户切歌/清空列表时，上一首的中断续播任务立即失效
    api.clearInterruptionResume()
    // 换歌即重置「连接断开重连」的预算与续播起点：新的一首歌重新算
    streamRetryAttempt = 0
    streamRetryResumeAt = 0
    if (streamRetryTimer) { clearTimeout(streamRetryTimer); streamRetryTimer = null }
    api.loadSong(song, { autoplay: true })
  }, { immediate: true })

  watch(() => store.isPlaying, (playing) => {
    if (!s.audio) return
    if (playing) {
      resumeAudio()
      setSpectrumActive(true)
      // 音频源缺失或已报错时，不能只 play()；重新取址并续播，修复后台恢复后点播放无反应。
      if ((!s.audio.src || s.audio.error) && store.currentSong) {
        api.loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
      } else if (s.audio.src) {
        const seq = s.loadSeq
        api.playAudio().then(status => {
          if (seq !== s.loadSeq || status !== 'failed') return
          store.isPlaying = false
          // 中断续播失败时保留断点等焦点回调/网页重试，不反复重新取地址。
          if (s.resumeAfterInterruption) {
            api.scheduleInterruptionResume()
            return
          }
          if (store.currentSong) {
            api.loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
          }
        })
      }
    } else {
      // 中断回调会先把 isPlaying 置 false 并设置续播标记，这里不能把它当作用户主动暂停清掉
      if (!s.resumeAfterInterruption) api.clearInterruptionResume()
      if (isNativeApp() && !s.resumeAfterInterruption) nativeSetPlaybackActive(false)
      setSpectrumActive(false)
      api.pauseAudioInternally()
      store.persistPlayback()
    }
  })

  watch(() => store.volume, (v) => {
    // 接入 Web Audio 后音量由 GainNode 控制，s.audio.volume 保持 1（避免双重衰减）
    if (s.audio && !isGraphActive()) s.audio.volume = v
    setGraphVolume(v)
  })

  watch(() => store.seekTime, (t) => {
    if (t >= 0 && s.audio && s.audio.src) {
      s.audio.currentTime = t
      store.currentTime = t
      store.seekTime = -1
    }
  })

  return {  }
}

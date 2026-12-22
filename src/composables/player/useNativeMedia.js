// 原生播控桥：mediaSession、Android 通知栏状态推送、锁屏/线控命令、耳机断开、焦点回调与媒体已停止兜底。
import { watch } from 'vue'
import { toAbsolute } from '../../services/api'
import { nativeUpdateState, nativeSetPlaybackActive, registerNativeMediaCommands, isNativeApp, nativeClearHeadsetPause, resolvePlayCommandTarget } from '../../utils/nativeMedia'

/**
 * 原生播控桥与媒体会话
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function useNativeMedia(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { handleHeadsetDisconnect, handleNativeMediaStopped, handlePlayPauseCommand, onNativeAudioFocusChange, pushNativeState, setupMediaSession, setupNativeMedia })

  const EXPLICIT_PLAY_GUARD_MS = 1500
  // 幂等，且以媒体元素真实状态为准收敛到「播放」或「暂停」。
  function handlePlayPauseCommand(cmd) {
    if (!store.currentSong) return
    const playing = api.isMediaPlaying()
    // playPause 的语义由媒体真实状态决定，不能用 Pinia 标志判断——通知栏图标
    // 与它可能在焦点交接期短暂错位（判定逻辑放在 nativeMedia 便于单测）。
    const target = resolvePlayCommandTarget(cmd, playing)
    if (!target) return
    if (target === 'pause') {
      if (store.isPlaying || playing) {
        api.clearInterruptionResume()
        if (store.isPlaying) store.togglePlay()
        else {
          api.pauseAudioInternally()
          store.persistPlayback()
        }
      }
      api.pushNativeState()
      return
    }
    // play / playPause：已经在出声就不重复发起，避免重复申请焦点把 Chromium 顶掉
    if (store.isPlaying && playing) {
      api.pushNativeState()
      return
    }
    api.clearInterruptionResume()
    s.explicitPlayUntil = Date.now() + EXPLICIT_PLAY_GUARD_MS
    s.explicitPlayRetried = false
    if (!store.isPlaying) {
      store.togglePlay()
    }
    // 【1.7.4 关键修复】显式播放必须有一条「不依赖原生回包」的出声路径。
    // 原因：App 长时间待在后台时，Android WebView 里的 JS 定时器会被 Chromium 冻结
    // （原生 eval 进来的任务照常执行，但 setTimeout/setInterval 不再触发），
    // 原生插件的调用回包同样要靠这套调度才能送达。此时 api.playAudio() 会永远卡在
    // `await nativeSetPlaybackActive(true)` 上——既等不到回包，也等不到 settleWith
    // 里那个基于定时器的超时兜底，媒体元素一次 play() 都没被调用。
    // 症状正是「通知栏按播放没反应，必须切回 App 才继续播」。
    // 这里直接让媒体元素起播；原生焦点申请并行发起，只用于原生侧的状态簿记与保活。
    const seq = s.loadSeq
    api.playAudioDirectly().then(status => {
      if (seq !== s.loadSeq) return
      if (status === 'playing') {
        api.pushNativeState()
        return
      }
      if (status === 'failed' && store.currentSong) {
        store.isPlaying = false
        api.loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
      }
    })
    api.pushNativeState()
  }

  // （起播/续播瞬间 Chromium 再申请焦点并把原生侧请求顶掉），只有真实 pause 事件才代表被打断。
  function onNativeAudioFocusChange(change) {
    const granted = typeof change === 'object' && change !== null ? !!change.granted : !!change
    // 【1.7.4 修复】只有「丢焦」才作废在途的播放请求。
    // 原实现对任何焦点回调都递增 s.nativeFocusRequestSeq，结果原生侧成串派发
    // 「已获焦」回调时（看门狗等待、焦点交接会连续派发），
    // 在途的 api.playAudio 全被判成 stale 丢弃，音频始终起不来：
    // 界面/通知显示「播放中」但没有声音，通知栏再点播放也只会被翻成暂停，
    // 必须切回 App 由 api.onWindowFocus 重新拉起 —— 正是「按播放没反应、切回 App 才继续」。
    // 丢焦仍然要作废：焦点已被收回，此时发声会立刻被系统再次暂停。
    if (!granted) s.nativeFocusRequestSeq++
    s.nativeAudioFocusGranted = granted
    console.log('[hutao] 收到原生焦点回调 granted =', granted)
    // 丢焦时也刷新通知：此刻的播放态以 pause 事件同步过的 store 为准
    if (!granted) api.pushNativeState()
    // 「想播但媒体已停」统一建立续播意图并交给门控续播，获焦与丢焦两种回调共用：
    // - 获焦：延迟获焦可能发生在首次播放阶段，此时没有 pause 事件，但 store 仍希望播放；
    // - 丢焦：上面的序号已让在途的 api.playAudio 作废（返回 stale）。若丢焦发生在
    //   「已申请焦点、还没调用 play()」的窗口内（被其他应用抢先），不会再有任何一方发起播放，
    //   界面却显示播放中；原实现在这种时候还会把续播意图清掉，只能切回 App 手动恢复。
    //   这里接手后是否真的出声仍由 api.resumeInterruptedAudio 的门控决定：对方还在出声就只是等待。
    // 用 api.markPlaybackInterrupted 建立意图：它会把界面与通知同步为暂停，等待期间不残留「播放中」。
    if (!s.resumeAfterInterruption && s.audio && s.audio.paused && !s.audio.ended && !s.audio.error
        && s.audio.src && store.currentSong) {
      api.markPlaybackInterrupted()
    }
    if (!s.resumeAfterInterruption) return
    // 不再因页面在后台而拦截：切后台后"对方结束即自动续播"正是需求本身，
    // 播放安全性由 api.resumeInterruptedAudio 里的门控检查（isOtherAppPlaying）保证。
    s.resumeRetryAttempt = 0
    // 走到这里说明本轮回调是「焦点已归还」（原生看门狗确认静默，或系统归还焦点）：
    // 让门控查询超时时按「对方已停」处理，见 api.resumeInterruptedAudio
    api.resumeInterruptedAudio(granted)
  }

  // 媒体会话：锁屏/通知栏显示歌曲信息与播放控制，也是 iOS Safari 后台持续播放的必要条件
  function setupMediaSession() {
    if ('mediaSession' in navigator) {
      const update = () => {
        if (!store.currentSong) return
        const cover = store.currentSong.cover
        navigator.mediaSession.metadata = new MediaMetadata({
          title: store.currentSong.title || '未知歌曲',
          artist: store.currentSong.artist || '未知歌手',
          album: store.currentSong.album || '胡桃音悦',
          artwork: cover ? [{ src: toAbsolute(cover), sizes: '512x512', type: 'image/jpeg' }] : []
        })
        navigator.mediaSession.playbackState = store.isPlaying ? 'playing' : 'paused'
      }
      try {
        // 【1.7.4】播控按「目标状态」执行，不再简单翻转播放标志。
        // 原因：播放标志与媒体元素真实状态可能不同步（例如系统暂停了媒体但没派发 pause 事件），
        // 这时按播放键若只翻转标志，就会把「播放」翻成「暂停」，表现为按了没反应；
        // 而切回页面时 api.onWindowFocus 会按真实状态自动续播，于是又出现
        // 「任务栏按播放没用、切到 App 才继续播」的现象。
        // 这里与原生通知栏命令共用同一套判定（以媒体元素真实状态为准）。
        navigator.mediaSession.setActionHandler('play', () => api.handlePlayPauseCommand('play'))
        navigator.mediaSession.setActionHandler('pause', () => api.handlePlayPauseCommand('pause'))
        navigator.mediaSession.setActionHandler('nexttrack', () => store.playNext())
        navigator.mediaSession.setActionHandler('previoustrack', () => store.playPrev())
      } catch { /* 个别平台不支持个别 action，忽略 */ }
      // cover 也要进依赖：设备媒体库的封面是异步回填的，歌曲对象不变但封面变了，
      // 不监听这个属性锁屏/媒体会话的 artwork 不会刷新
      watch(() => [store.currentSong, store.currentSong?.cover, store.isPlaying], update)
    }
    // Android 原生播控桥：Capacitor 的 WebView 不桥接 mediaSession，
    // 需要把同样的状态推给前台服务，才能显示带 上一首/播放暂停/下一首 的 MediaStyle 通知
    api.setupNativeMedia()
  }

  // 把当前歌曲与播放状态推给 Android 通知栏（nativeUpdateState 内部按内容签名节流，可高频调用）
  function pushNativeState() {
    const song = store.currentSong
    nativeUpdateState({
      title: song ? song.title || '未知歌曲' : '',
      artist: song ? song.artist || '未知歌手' : '',
      album: song ? song.album || '胡桃音悦' : '',
      cover: song && song.cover ? toAbsolute(song.cover) : '',
      playing: store.isPlaying,
      // s.audio.ended 才能区分“自然播完”和“用户暂停”，原生据此切 STOPPED/PAUSED 及状态栏图标
      ended: !!s.audio?.ended,
      // 被系统打断、正等着自动续播：原生据此判断「用户还想听歌」，
      // 后台时保持出声防止被国产 ROM 冻结进程（冻结会抢在 pause 事件之前，网页就收不到中断信号了）
      interrupted: s.resumeAfterInterruption,
      // 【1.7.5 新增】真实出声状态：与「界面播放标志」分开报。
      // 后台久置时 WebView 渲染进程可能被冻结，界面显示「播放中」但实际一点声音都没有；
      // 原生侧靠这个字段判断「用户点了播放到底有没有响」，没响就把 App 拉回前台唤醒渲染进程。
      audible: api.isMediaPlaying(),
      // 元数据未就绪时 s.audio.currentTime 还是 0，用已恢复的 store.currentTime 兜底，
      // 避免通知栏/锁屏在后台恢复瞬间把进度显示成 0。
      position: s.audio && s.audio.readyState > 0 ? s.audio.currentTime : store.currentTime,
      // 总时长（秒）：原生用它填 MediaMetadata 的 DURATION，锁屏进度条与 vivo 原子岛才能显示总时长
      // store.duration 来自 s.audio.duration，metadata 未就绪时是 NaN/Infinity，由 nativeMedia 过滤
      duration: store.duration
    })
  }

  /**
   * 耳机 / 蓝牙断开：按「用户主动暂停」处理，绝不按「被其他应用临时打断」处理。
   *
   * 根因：api.onAudioPause 会把任何媒体 pause 事件都建立成「待自动续播」的中断意图，
   * 原生还有 5 秒静默看门狗；系统因拔耳机暂停媒体后，这套机制会在几秒内把音乐
   * 又从扬声器放出来，用户看到的就是「耳机断了 App 还在播」。所以这里必须先
   * api.clearInterruptionResume() 掐断续播链路，再走用户主动暂停路径落盘并释放焦点。
   */
  function handleHeadsetDisconnect() {
    if (!store.currentSong && !s.resumeAfterInterruption) return
    api.clearInterruptionResume()
    // isPlaying 为真时走 togglePlay：它的 watch 会同步释放原生焦点、暂停媒体并落盘；
    // 为假（例如系统已先暂停媒体、前端刚建立续播意图）时不能 toggle，否则会翻成播放，
    // 需按用户主动暂停收尾，避免残留的音频焦点请求挡住下一次手动播放。
    if (store.isPlaying) {
      store.togglePlay()
    } else {
      if (s.audio && !s.audio.paused) api.pauseAudioInternally()
      if (isNativeApp()) nativeSetPlaybackActive(false)
      store.persistPlayback()
    }
    api.pushNativeState()
    // 通知原生解除自动续播抑制（旧版 APK 无此方法时 nativeMedia 内部静默跳过）
    nativeClearHeadsetPause()
  }

  /**
   * 原生侧确认「系统里已经没有任何媒体在出声」，但本应用仍处于「用户想听歌」状态。
   *
   * 触发来源：原生后台监督器。国产 ROM 会在 App 静默后用 cgroup 冻结进程，冻结可能抢在
   * WebView 派发「媒体被暂停」的 pause 事件之前——网页侧完全不知情，
   * 「检测中断 → 建立续播意图 → 门控续播」那条链路根本没机会跑。
   * 原生侧能独立判断「我们还想听歌，但系统里已经没人出声」，所以由它来兜底。
   *
   * 处理：不管媒体元素自称什么状态，都强制走一次「重新出声」：
   * - 元素已是暂停态：走正常的中断续播路径；
   * - 元素自称在播（Chromium 只挂起了输出、没把元素置为 paused）：play() 对「在播」的
   *   元素是空操作（不会重新出声），必须先 pause 再 play。
   */
  function handleNativeMediaStopped() {
    if (!store.currentSong || !s.audio) return
    // 用户已主动暂停或切歌：不打扰
    if (!store.isPlaying && !s.resumeAfterInterruption) return
    console.log('[hutao] 收到原生「媒体已停止」通知，强制恢复播放')
    const claimsPlaying = !!(s.audio.src && !s.audio.paused && !s.audio.ended && !s.audio.error)
    if (claimsPlaying) {
      // Chromium 只挂起输出、没把元素置为 paused 时，play() 对「在播」的元素是空操作，
      // 必须先暂停再播。这里同步重播、不用 setTimeout 延后——后台久置时网页定时器
      // 被冻结，延后的重播永远排不上队，刚恢复的声音会被自己掐断，
      // 表现为「按播放键响一下就没声」。
      s.resumeAfterInterruption = true
      api.pauseAudioInternally()
      const seq = s.loadSeq
      api.playAudioDirectly().then(status => {
        if (seq !== s.loadSeq) return
        if (status === 'playing') {
          s.resumeAfterInterruption = false
          api.pushNativeState()
        }
      })
      return
    }
    // 媒体确实已暂停，但网页侧明确想播：直接重新起播。
    // 不能走门控续播——它要先等原生回答「别人是否在出声」，而后台久置时那个回包
    // 与它的超时兜底都指望不上，等下去只会一直不出声。
    if (store.isPlaying) {
      s.resumeAfterInterruption = false
      const seq = s.loadSeq
      api.playAudioDirectly().then(status => {
        if (seq === s.loadSeq && status === 'playing') api.pushNativeState()
      })
      return
    }
    // 正常路径：媒体确实已暂停，建立续播意图并走门控续播
    if (!api.markPlaybackInterrupted()) return
    api.resumeInterruptedAudio(true)
  }

  // 注册原生命令入口：通知按钮/锁屏/线控/耳机断开由原生 eval 回调到这里，交给 store 执行真正的播控
  function setupNativeMedia() {
    registerNativeMediaCommands((cmd, arg) => {
      // 焦点回调由原生直接通知，处理函数内部已同步 UI/通知，不能再走后面的旧状态推送。
      if (cmd === 'audioFocusChange') {
        api.onNativeAudioFocusChange(arg)
        return
      }
      // 耳机断开是独立语义：清续播意图 + 用户主动暂停，处理完立即返回
      if (cmd === 'headsetDisconnect') {
        api.handleHeadsetDisconnect()
        return
      }
      // 原生确认「系统里已无任何媒体出声」：强制重新出声（网页可能压根没收到 pause 事件）
      if (cmd === 'mediaStopped') {
        api.handleNativeMediaStopped()
        return
      }
      switch (cmd) {
        case 'play':
        case 'pause':
        case 'playPause':
          api.handlePlayPauseCommand(cmd)
          break
        case 'next':
          store.playNext()
          break
        case 'prev':
          store.playPrev()
          break
        default:
          // seek / 未知命令暂不支持（歌词点击跳转由界面操作），忽略即可
          break
      }
      // 命令落地后立即同步一次状态，保证通知栏按钮图标与实际播放一致
      api.pushNativeState()
    })
    // 切歌/播放暂停/时长就绪都是关键状态变化，立即刷新通知（进度由 timeupdate 顺带低频同步）
    // duration 入 watch：s.audio loadedmetadata 后原生才拿得到总时长，锁屏进度条与原子岛需要它
    // cover 进依赖：设备歌曲封面异步回填后按 id patch 进队列/当前歌曲，
    // 歌曲引用没变，不监听 cover 通知栏与锁屏就不会换成真封面（nativeUpdateState 内部有签名节流）
    watch(() => [store.currentSong, store.currentSong?.cover, store.isPlaying, store.duration], api.pushNativeState)
    // 歌词页设置面板切换「原子岛」开关后广播该事件：开关值已进入推送签名，立即重推即可生效
    window.addEventListener('hutao-native-refresh', api.pushNativeState)
    api.pushNativeState()
  }

  // 切歌异步令牌：api.loadSong 内有多个 await（取播放地址/歌词），
  return {  }
}

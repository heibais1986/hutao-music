// 中断续播：音频焦点被打断后的意图标记、轮询、原生看门狗、退避重试与页面可见性/网络事件。
// 这里集中了国产 ROM 后台冻结相关的兼容逻辑，改动前务必真机回归。
import { resumeAudio } from '../../utils/spectrum'
import { nativeIsOtherAppPlaying, nativeStartResumeWatch, nativeStopResumeWatch, isNativeApp } from '../../utils/nativeMedia'

/**
 * 中断续播与音频焦点恢复
 * @param rt createPlayerRuntime 返回的共享运行时（store / s / ui / api / router / route）
 */
export function usePlaybackResume(rt) {
  const { store, s, ui, api, router, route } = rt
  // 注册跨模块方法：函数声明会提升，放在函数体开头也能保证组装期的 immediate watch 拿得到
  Object.assign(api, { clearInterruptionResume, doResumeInterruptedAudio, handleInterruptedPause, markPlaybackInterrupted, onNetworkOnline, onVisibilityChange, onWindowFocus, resumeInterruptedAudio, saveProgressOnHide, scheduleInterruptionResume, scheduleResumeWaitRetry, startResumePolling, stopResumePolling })

  let resumeRetryTimer = null
  let resumeStableTimer = null
  // 等待其他应用停止出声的轮询定时器：自动续播前的安全检查用（见 api.resumeInterruptedAudio）
  let resumePollTimer = null
  // 轮询已进行的秒数：超过上限自动停止（对方长时间播放时不再每秒打扰系统，
  // 用户回到前台/点播放仍可续播），避免无限轮询耗电
  let resumePollTicks = 0
  const RESUME_POLL_MAX_TICKS = 90
  const RESUME_RETRY_DELAYS = [600, 1400, 3000, 5000]
  const RESUME_MAX_ATTEMPTS = 10
  // 「等系统归还焦点」的兜底重试：
  // 系统通常在对方彻底放弃焦点后把焦点还给本应用；但对方若只是暂停却仍持有焦点
  // （不少视频/音乐应用如此），焦点可能一直不回来，等待就成了死路，
  // 表现为「被其他 app 打断后再也恢复不了播放」。这里每 3 秒重新走一次门控：
  // 确认对方确实不再出声就重新申请焦点并播放，否则继续等。
  const RESUME_WAIT_RETRY_MS = 3000
  const RESUME_WAIT_MAX_RETRIES = 20
  let resumeWaitTimer = null
  let resumeWaitRetries = 0
  function clearInterruptionResume() {
    s.resumeAfterInterruption = false
    s.resumeRetryAttempt = 0
    // 用户主动暂停/切歌/失败收尾时，显式播放保护窗口一并失效
    s.explicitPlayUntil = 0
    s.explicitPlayRetried = false
    if (resumeRetryTimer) {
      clearTimeout(resumeRetryTimer)
      resumeRetryTimer = null
    }
    if (resumeStableTimer) {
      clearTimeout(resumeStableTimer)
      resumeStableTimer = null
    }
    // 「等系统归还焦点」的兜底重试一并作废：续播意图已清，重试没有意义
    if (resumeWaitTimer) {
      clearTimeout(resumeWaitTimer)
      resumeWaitTimer = null
    }
    resumeWaitRetries = 0
    // 等待焦点的标记同样作废：用户已主动暂停/切歌，不再需要自动拿焦点
    s.waitingForFocus = false
    api.stopResumePolling()
    // 原生看门狗同步停止：续播意图已不存在，后台不再需要等待打断方结束
    if (isNativeApp()) nativeStopResumeWatch()
    // 把「续播意图已清除」同步给原生：它据此决定后台还要不要保持出声保活。
    // 不通知的话原生会一直以为用户还想听歌，白白占着音频通道耗电。
    api.pushNativeState()
  }

  // 停止"等其他应用出声结束"的轮询
  function stopResumePolling() {
    if (resumePollTimer) {
      clearInterval(resumePollTimer)
      resumePollTimer = null
    }
    resumePollTicks = 0
  }

  // 「媒体已停、既不出声也没有任何等待/重试」的状态，后台只能切回 App 手动恢复。
  function handleInterruptedPause() {
    // 媒体元素被系统暂停时 Pinia 可能仍为 true；以真实 pause 事件为准立即同步 UI 与通知
    if (!api.markPlaybackInterrupted()) return
    console.log('[hutao] 媒体被打断，建立续播意图')
    // 不按缓存的「是否临时丢焦」决定续播还是放弃（见 s.nativeFocusRequestSeq 处说明）：
    // 一律进入门控续播——对方仍在出声就等待，对方已停才续播，通话中不会抢声音。
    if (isNativeApp()) api.resumeInterruptedAudio()
    else api.scheduleInterruptionResume()
  }

  // 等待其他应用停止出声的轮询：每秒查一次系统真实播放状态，对方结束即自动续播。
  // 为什么轮询而不是等焦点回调：vivo 等厂商会冻结后台进程，音频焦点的 GAIN 回调
  // 可能在冻结期间丢失；且本应用正常播放期间焦点条目会被 Chromium 接管（打断时被
  // 打断方顶掉），打断方释放焦点后系统不会再通知本应用，轮询是前台阶段唯一可靠的触发源。
  // App 切后台时轮询自动停止（冻结环境下定时器也不会执行），回前台由 api.onWindowFocus 再检查。
  function startResumePolling() {
    if (resumePollTimer) return
    resumePollTicks = 0
    resumePollTimer = setInterval(() => {
      if (!s.resumeAfterInterruption || document.hidden || !s.audio
          || (!s.audio.paused && !s.audio.ended)) {
        // 意图被清除/切后台/媒体已在播（Chromium 自动续播）：轮询完成使命
        api.stopResumePolling()
        return
      }
      // 达到上限：停止轮询，保留续播意图，交给用户手动播放或下次回前台检查
      if (++resumePollTicks > RESUME_POLL_MAX_TICKS) {
        api.stopResumePolling()
        return
      }
      nativeIsOtherAppPlaying().then(other => {
        if (!s.resumeAfterInterruption) return
        if (other && other.playing) return
        api.stopResumePolling()
        api.resumeInterruptedAudio()
      })
    }, 1000)
  }

  // 按递增间隔重试续播：仅网页端在焦点事件缺失时兜底；原生端必须等 AudioManager 明确归还焦点
  function scheduleInterruptionResume() {
    if (!s.resumeAfterInterruption || resumeRetryTimer || resumeStableTimer) return
    if (isNativeApp() || document.hidden || s.resumeRetryAttempt >= RESUME_MAX_ATTEMPTS) return
    const delay = RESUME_RETRY_DELAYS[Math.min(s.resumeRetryAttempt, RESUME_RETRY_DELAYS.length - 1)]
    resumeRetryTimer = setTimeout(() => {
      resumeRetryTimer = null
      api.resumeInterruptedAudio()
    }, delay)
  }

  /**
   * 「等系统归还焦点」的兜底重试。
   *
   * 为什么需要：api.playAudio() 返回 waiting（系统说「稍后给你焦点」）后，前端只能干等系统的
   * AUDIOFOCUS_GAIN 回调。但焦点归还是有条件的——对方必须**放弃**焦点；若对方只是暂停却仍
   * 持有焦点（不少视频/音乐应用暂停后仍占着焦点），系统不会归还，等待就变成了死路，
   * 表现为「被其他 app 打断后再也恢复不了播放，必须切回 App 手动点」。
   * 这里定时重新走一次门控：确认对方确实不出声了就重新申请焦点并播放。
   */
  function scheduleResumeWaitRetry() {
    if (resumeWaitTimer) return
    resumeWaitTimer = setTimeout(() => {
      resumeWaitTimer = null
      // 续播意图已被清除（用户暂停/切歌）且不是「手动点播放等焦点」：不必再试
      if (!s.resumeAfterInterruption && !s.waitingForFocus) return
      // 媒体已经在播说明已经恢复，不必重试
      if (s.audio && !s.audio.paused && !s.audio.ended && !s.audio.error) {
        s.waitingForFocus = false
        return
      }
      if (resumeWaitRetries >= RESUME_WAIT_MAX_RETRIES) {
        // 反复拿不到焦点：网页侧不再自己重试（继续重试只是在反复读同一个陈旧状态），
        // 把原生看门狗留着兜底——它会在对方真正静默后再次派发恢复指令，
        // 且原生侧的「焦点保鲜」会在通道空闲时丢弃陈旧请求重新申请焦点。
        console.log('[hutao] 等待焦点重试次数用尽，交给原生看门狗兜底')
        s.waitingForFocus = false
        nativeStartResumeWatch()
        return
      }
      resumeWaitRetries++
      if (s.resumeAfterInterruption) {
        api.resumeInterruptedAudio(true)
      } else {
        // 手动点播放被系统延迟授予：重新走一次发声入口。
        // 原生侧此时会做「焦点保鲜」——确认系统里已无人出声就丢弃陈旧的延迟请求
        // 并重新申请，通道空闲时立刻拿到 GRANTED，媒体随即出声。
        const seq = s.loadSeq
        api.playAudio().then(status => {
          if (seq === s.loadSeq && status === 'playing') s.waitingForFocus = false
        })
      }
    }, RESUME_WAIT_RETRY_MS)
  }

  // 从保存的断点继续播放。恢复前先做安全检查：系统里是否还有其他应用在出声？
  // 原因：vivo 等厂商会冻结后台进程，音频焦点的 GAIN 回调可能丢失，"已获焦"标志过期不可信；
  // 若此时还有通话/视频在播就贸然申请焦点，会把对方打断。因此：
  // - 没有其他应用出声 → 焦点冲突事实上已消失，立即续播（同时纠正过期的 granted 标志）；
  // - 仍有应用在出声 → 保持暂停，由原生看门狗每秒查询，对方结束并静默 5 秒后自动续播
  //   （前台可见时 JS 轮询并行工作，响应更快；切后台后只有原生看门狗能继续运行）。
  // 注意：这里不再拦截 document.hidden——切后台后自动续播正是需求本身，
  // 播放安全性由门控检查（isOtherAppPlaying）保证，与页面可见性无关。
  // focusReturned：本次续播由「焦点已归还」的回调触发——原生看门狗已确认对方静默满 5 秒，
  // 或系统在通话结束后归还了焦点。只有这种情况下的查询超时才按「对方已停」处理，见下方门控处。
  // 恢复尝试是否已在进行中。
  // 【1.7.4 新增】原生侧在等待/交接期间会连续派发「已获焦」回调与「媒体已停止」指令，
  // 每次都进来重试会互相作废（api.playAudio 用序号丢弃在途请求），结果每次都是 stale、
  // 声音始终起不来。这里限制同一时间只跑一轮恢复。
  let resumeInFlight = false

  async function resumeInterruptedAudio(focusReturned = false) {
    // 已有恢复尝试在跑：不重复发起，避免与在途请求互相作废
    if (resumeInFlight) return
    resumeInFlight = true
    try {
      await api.doResumeInterruptedAudio(focusReturned)
    } finally {
      resumeInFlight = false
    }
  }

  // 真正的中断续播流程（由 api.resumeInterruptedAudio 加锁调用）
  async function doResumeInterruptedAudio(focusReturned = false) {
    if (!s.resumeAfterInterruption || !s.audio || !store.currentSong) return
    // 媒体已经在播就不必再恢复：可能是 Chromium 在焦点归还后自动续播，或上一轮恢复已成功。
    // 此时若再走 api.playAudio 重新申请原生焦点，会把 Chromium 刚拿到的焦点顶掉，
    // 系统随即把刚恢复的媒体元素又暂停，形成"恢复→马上暂停"的振荡。这里只纠正 UI 即可。
    if (s.audio.src && !s.audio.paused && !s.audio.ended && !s.audio.error) {
      if (!store.isPlaying) store.isPlaying = true
      return
    }
    if (isNativeApp()) {
      // 【修复】门控查询带超时兜底：进程被厂商冻结再解冻的窗口里，原生回包可能到不了网页，
      // 原先的 Promise 会永远不结束，续播就卡死在这一行。超时后的取值分两种：
      // 焦点已归还的回调入口按「对方已停」（看门狗已确认静默，正是要在这个窗口里把播放拉起来）；
      // 其余入口按「对方仍在播」保守等待，之后交给看门狗。
      const other = await nativeIsOtherAppPlaying(!focusReturned)
      // 等待期间续播意图可能已被清除（用户暂停/切歌/播完）
      if (!s.resumeAfterInterruption) return
      // 【修复】等待期间媒体可能已被另一条路径拉起（看门狗、轮询、通知栏播放与本函数并发）。
      // 此时再走 api.playAudio 会重新申请焦点，把 Chromium 刚拿到的焦点顶掉，
      // 刚恢复的媒体随即又被系统暂停，所以这里与函数入口一样再确认一次。
      if (s.audio.src && !s.audio.paused && !s.audio.ended && !s.audio.error) return
      console.log('[hutao] 续播门控检查：对方仍在出声 =', !!(other && other.playing))
      if (other && other.playing) {
        s.nativeAudioFocusGranted = false
        api.startResumePolling()
        // 原生看门狗：切后台后 JS 轮询会被节流停摆，由原生 Handler 接管等待
        nativeStartResumeWatch()
        return
      }
      s.nativeAudioFocusGranted = true
    }
    s.resumeRetryAttempt++
    if (s.audio.error || !s.audio.src) {
      api.loadSong(store.currentSong, {
        resumeTime: store.currentTime,
        autoplay: true,
        forceRefresh: true
      })
      return
    }
    resumeAudio()
    if (store.isPlaying) {
      api.playAudio().then(status => {
        console.log('[hutao] 续播尝试结果 =', status)
        // 'waiting'（延迟获焦）的兜底重试已在 api.playAudio 内部统一挂好，这里不重复处理
        if (status !== 'failed' || !s.resumeAfterInterruption) return
        store.isPlaying = false
        api.pushNativeState()
        // 恢复失败（如网络抖动）：重新拉起原生看门狗，等条件满足后再试；
        // 网页端用有界重试兜底。
        nativeStartResumeWatch()
        api.scheduleInterruptionResume()
      })
    } else {
      // 交给 isPlaying 监听统一发起播放，避免焦点回调与监听器重复调用 play。
      store.isPlaying = true
    }
  }

  // 媒体真实暂停后保存断点并标记续播；不主动调用 pause，避免与系统焦点交接互相触发
  function markPlaybackInterrupted() {
    if (!s.audio || !store.currentSong || s.audio.ended || s.audio.error) return false
    // 用户主动暂停后即使收到焦点回调也不能被重新标记为“待续播”；加载中则允许保留续播意图。
    if (!store.isPlaying && !s.resumeAfterInterruption) return false
    store.currentTime = s.audio.currentTime
    s.resumeAfterInterruption = true
    // 新一轮中断：重置「等焦点」的重试预算
    resumeWaitRetries = 0
    if (resumeStableTimer) {
      clearTimeout(resumeStableTimer)
      resumeStableTimer = null
    }
    if (store.isPlaying) store.isPlaying = false
    store.persistPlayback()
    api.pushNativeState()
    return true
  }

  // 原生焦点变化回调：来源是系统音频焦点回调，或原生续播看门狗（对方静默满 5 秒后派发）。
  // 焦点回调不等于媒体中断：Chromium 自己也会申请焦点，加载/起播阶段插件会收到一次「假丢失」
  // App 恢复前台时优先处理音频中断；visibilitychange/focus/pageshow 三种信号互为补充
  function onWindowFocus() {
    if (!s.audio || document.hidden) return
    if (s.resumeAfterInterruption) {
      // 真正重新获得前台焦点后重置退避，确保长时间电话结束后能立即重试
      s.resumeRetryAttempt = 0
      api.resumeInterruptedAudio()
      return
    }
    if (store.isPlaying && s.audio.paused && !s.audio.ended && !s.audio.error && s.audio.src) {
      // 兜底：系统暂停事件丢失时，先建立统一的中断标记，再受原生焦点门禁控制续播。
      if (api.markPlaybackInterrupted()) api.resumeInterruptedAudio()
    }
  }

  function onVisibilityChange() {
    if (!s.audio) return
    if (document.hidden) {
      // 切到后台立即落盘进度，WebView 随后被系统回收也能恢复。
      store.currentTime = s.audio.currentTime
      store.persistPlayback()
      return
    }
    resumeAudio()
    // 与 focus/pageshow 共用同一恢复入口，避免绕过焦点门禁直接调用 play。
    api.onWindowFocus()
  }

  // 页面隐藏/卸载前保存进度；网络恢复时若正在播放但音频已失效，重新取址续播。
  function saveProgressOnHide() {
    if (!s.audio) return
    store.currentTime = s.audio.currentTime
    store.persistPlayback()
  }

  function onNetworkOnline() {
    if (!s.audio || !store.isPlaying || !store.currentSong) return
    if (s.audio.error || !s.audio.src || s.audio.readyState === 0) {
      api.loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
    }
  }
  return {  }
}

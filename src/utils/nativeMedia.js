// 原生播控桥接：把网页播放状态推给 Android 通知栏控制条，并接收通知按钮的命令。
//
// 为什么需要单独一个模块：
// Capacitor 的 WebView 不会把 navigator.mediaSession 接到 Android 平台的 MediaSession，
// 所以网页里设置的锁屏信息不会变成通知栏里「正在播放 + 播放/暂停/上一首/下一首」的控制条。
// 原生侧由 com.hutao.music.MusicControlPlugin 提供 updateState（推送状态）与 stop（收起通知），
// 并用 Bridge.eval 调用这里的 window.__hutaoMediaCmd 把按钮点击、耳机断开等事件送回网页。
//
// 网页版（浏览器）里 window.Capacitor 不存在，所有方法退化为空操作，不影响播放。

// 取原生插件代理：非原生环境或插件未注册时返回 null
function plugin() {
  const cap = window.Capacitor
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null
  return (cap.Plugins && cap.Plugins.MusicControl) || null
}

// 等待原生回包的上限（毫秒）。实测 vivo 上进程被系统冻结再解冻的窗口里，原生侧已经执行了请求，
// 回包却到不了网页，Promise 永远不结束；不设上限的话播放流程会一直卡在等结果上
// （通知栏点播放没反应就是这么来的）。超时后按各方法的默认值继续，见下方两个函数。
const NATIVE_CALL_TIMEOUT_MS = 1500

// 给原生调用加超时：超时或原生报错都按 fallback 返回，调用方不用再各自 try/catch
function settleWith(promise, fallback) {
  return new Promise(resolve => {
    let settled = false
    let timer = 0
    const finish = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    // 这里的 setTimeout 嵌套层数为 0，不受 Chromium 对后台页面深层定时器的分钟级节流，到点会执行
    timer = setTimeout(() => finish(fallback), NATIVE_CALL_TIMEOUT_MS)
    Promise.resolve(promise).then(value => finish(value), () => finish(fallback))
  })
}

// 是否运行在原生 App 内（前端据此决定要不要通知前台服务）
export function isNativeApp() {
  return !!plugin()
}

// 是否运行在 Capacitor 原生容器里（Android / iOS 都算）。
//
// 与上面的 isNativeApp() 是两件事，别混用：
// - isNativeApp() 问的是「有没有 Android 的 MusicControl 插件」，只有 Android 有，
//   用来决定要不要走 Android 那套通知栏/前台服务/音频焦点逻辑；
// - isNativePlatform() 问的是「是不是在原生容器里」，直连平台 API、lx 音源这些
//   依赖 CapacitorHttp（原生 HTTP、不受 CORS 限制）的能力，Android 与 iOS 都能用，
//   所以它们的判定必须用这个，否则 iOS 上会退化成只能走服务端接口。
export function isNativePlatform() {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())
}

// 上一次推送的内容签名：相同内容不再重复调用原生，避免高频刷新通知导致闪烁与耗电
let lastSignature = ''
let lastPushAt = 0

/**
 * 原子岛（vivo 原子通知）开关：由歌词页设置面板写入 localStorage，
 * 原生侧根据它决定要不要下发独立原子通知（ID 1002）。
 *
 * 【1.1.2 改动】默认由「开」改为「关」：1.1.1 在 X100 Pro 上实测确认，
 * 本应用包名（com.hutao.music）不在 vivo 原子通知的受理名单内，
 * 下发后系统不会出岛，只会多显示一条重复的「正在播放」普通通知，污染通知栏。
 * 因此只有显式写入 'on' 才下发；老用户若此前没手动改过（值为 null）也会自动关闭。
 * 保留开关是为了将来若拿到 vivo 白名单可重新启用，不删功能代码。
 */
export function superxEnabled() {
  return localStorage.getItem('lyricsSuperx') === 'on'
}

/**
 * 推送播放状态到原生通知栏。
 * @param {object} s
 * @param {string} s.title    歌名
 * @param {string} s.artist   歌手
 * @param {string} s.album    专辑（可空）
 * @param {string} s.cover    封面绝对地址（http/https，原生负责下载）
 * @param {boolean} s.playing 是否正在播放
 * @param {boolean} s.ended   是否自然播完（与主动暂停区分，供系统媒体会话使用）
 * @param {boolean} s.interrupted 是否被系统打断、正在等待自动续播（1.6.8 新增）。
 *   原生据此判断「用户还想听歌」：后台时保持出声以防被国产 ROM 冻结进程。
 * @param {boolean} s.audible 媒体元素此刻是否真的在出声（1.7.5 新增）。
 *   与 playing（界面播放标志）分开：后台久置时 WebView 渲染进程可能被冻结，
 *   界面标志是「播放中」但实际没有声音。原生侧据此判断「点了播放到底有没有响」，
 *   必要时把 App 拉回前台唤醒渲染进程（否则通知栏播放键永远带不起声音）。
 * @param {number} s.position 当前进度（秒）
 * @param {number} s.duration 总时长（秒，可缺省；metadata 未就绪时为 NaN/Infinity，原生按未知处理）
 */
export function nativeUpdateState(s) {
  const p = plugin()
  if (!p || !s) return
  // 封面只接受 http(s) 绝对地址：原生用 HttpURLConnection 下载，
  // data:/blob: 之类的地址交给原生反而解析失败（App 已声明 allowsCleartextTraffic）
  let cover = typeof s.cover === 'string' ? s.cover : ''
  if (cover.startsWith('//')) cover = 'https:' + cover // 协议相对地址：原生没有 document 可继承协议
  if (!/^https?:\/\//i.test(cover)) cover = ''
  const playing = !!s.playing
  const ended = !!s.ended && !playing
  // 被打断且当前没在出声时才算「等待续播」；正在出声时以 playing 为准
  const interrupted = !!s.interrupted && !playing
  // 真实出声状态：没有这个字段时按 playing 兜底（与老版网页行为一致）
  const audible = s.audible === undefined ? playing : !!s.audible
  const title = s.title || ''
  const artist = s.artist || ''
  const album = s.album || ''
  // 时长只有正有限值才有意义；NaN/Infinity 传过去会让系统显示离谱总时长
  const duration = Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 0
  // 原子岛开关纳入签名：用户在设置面板里切换后要立刻生效，不能等节流窗口
  const superx = superxEnabled()
  // 签名不含进度：播放中进度每秒变化，纳入会导致通知每秒重建
  // 结束态也纳入签名：必须突破进度节流，立即把状态栏图标和系统媒体会话切到停止态
  // interrupted 同样纳入签名：被打断/恢复的切换必须立刻让原生知道，否则保活会停错时机
  // audible 同样纳入签名：真的出声/哑掉的变化要立刻让原生知道（它决定要不要唤醒渲染进程）
  const signature = `${title}|${artist}|${album}|${cover}|${playing}|${ended}|${interrupted}|${audible}|${duration}|${superx}`
  const now = Date.now()
  const keyChanged = signature !== lastSignature
  // 节流：内容未变时最多每 15 秒同步一次进度（用于锁屏/系统面板的时间位置），内容变了立刻推
  if (!keyChanged && now - lastPushAt < 15000) return
  lastSignature = signature
  lastPushAt = now
  // 插件方法返回 Promise，失败（如旧版 APK 无此插件）不影响网页播放
  p.updateState({
    title,
    artist,
    album,
    cover,
    playing,
    ended,
    interrupted,
    audible,
    position: Number(s.position) || 0,
    duration,
    superxEnabled: superx
  }).catch(() => {})
}

// 播放/主动暂停时申请或释放原生音频焦点；返回值 granted 表示可立即播放，delayed 表示等待系统回调。
// 申请超时或报错时按「可立即播放」处理：提前申请焦点只是起播前的把关，媒体起播时 Chromium 自己
// 也会申请，通话等场景仍会被系统挡住，不会因此抢到别人的声音；而卡住不返回才是最糟的结果。
export function nativeSetPlaybackActive(active) {
  const p = plugin()
  if (!p || typeof p.setPlaybackActive !== 'function') return Promise.resolve({ granted: true, delayed: false })
  return settleWith(
    p.setPlaybackActive({ active: !!active }),
    active ? { granted: true, delayed: false } : { granted: false, delayed: false }
  )
}

// 查询是否有其他应用正在播放媒体音频（自动续播前的安全检查，见原生插件同名方法注释）。
// fallbackPlaying：查询超时或报错时采用的结果。默认按「仍在播放」保守等待；
// 只有原生看门狗已确认对方静默（或系统已归还焦点）的续播入口才传 false，否则在回包丢失的
// 解冻窗口里会永远等下去。
export function nativeIsOtherAppPlaying(fallbackPlaying = true) {
  const p = plugin()
  const fallback = { playing: fallbackPlaying }
  if (!p || typeof p.isOtherAppPlaying !== 'function') return Promise.resolve({ playing: false })
  return settleWith(p.isOtherAppPlaying(), fallback)
}

// 启动原生"等待打断方结束"看门狗：切后台后 JS 定时器被 Chromium 强力节流，
// 由原生 Handler 每秒查询系统播放状态，对方结束并静默 5 秒后派发恢复回调。
// 等待期间原生还会播放一段无声音轨（走提示音流）保活：vivo 等厂商会在应用退到后台且不出声后冻结进程，
// 冻结后看门狗停摆且无法自救（闹钟被系统清除、定时任务不执行），只能靠"仍在出声"避免被冻结。
// 前端 JS 轮询只在可见时工作，两者互补（见原生插件方法注释）。
export function nativeStartResumeWatch() {
  const p = plugin()
  if (!p || typeof p.startResumeWatch !== 'function') return
  p.startResumeWatch().catch(() => {})
}

// 停止原生看门狗：用户暂停/切歌/恢复成功等清除续播意图的场景调用
export function nativeStopResumeWatch() {
  const p = plugin()
  if (!p || typeof p.stopResumeWatch !== 'function') return
  p.stopResumeWatch().catch(() => {})
}

/**
 * 网页已按「用户主动暂停」处理完耳机断开，解除原生的自动续播抑制。
 * 旧版 APK 没有 clearHeadsetPause 插件方法时静默跳过：网页自己已清掉续播意图，
 * 不影响播放；原生侧另有 15 秒兜底超时，抑制不会永久残留。
 */
export function nativeClearHeadsetPause() {
  const p = plugin()
  if (!p || typeof p.clearHeadsetPause !== 'function') return
  p.clearHeadsetPause().catch(() => {})
}

/**
 * 把通知栏播放类命令解析成明确的「播放 / 暂停」。
 *
 * playPause 必须以媒体元素真实状态为准，而不是 UI 标志：起播瞬间原生插件与
 * Chromium 各自持有一份音频焦点，UI 标志可能领先或滞后媒体几十毫秒。若按
 * UI 标志翻转，一次点击就会被当成第二次切换，表现为「点播放响一下就停」。
 *
 * @param {string} cmd play | pause | playPause
 * @param {boolean} mediaPlaying 媒体元素此刻是否真的在出声
 * @returns {'play'|'pause'|''} 非播放类命令返回空串
 */
export function resolvePlayCommandTarget(cmd, mediaPlaying) {
  if (cmd === 'playPause') return mediaPlaying ? 'pause' : 'play'
  if (cmd === 'play' || cmd === 'pause') return cmd
  return ''
}

/**
 * 显式播放后立刻收到 pause，是否应当做一次安全重试。
 *
 * 只对「刚由通知栏/锁屏发起的播放」生效，且必须先确认系统里没有其他应用在出声，
 * 避免把真实来电、耳机断开或其他播放器的中断误救回来。每个保护窗口只重试一次。
 */
export function isStartupPauseRecoverable({
  now, until, interruptionPending, wantsPlay, ended, error, otherPlaying
}) {
  if (!until || now >= until || interruptionPending) return false
  if (!wantsPlay || ended || error) return false
  if (otherPlaying) return false
  return true
}

/**
 * 注册原生 → 网页的命令入口（通知按钮 / 锁屏 / 线控 / 音频焦点变化 / 耳机断开）。
 * @param {(cmd: string, arg: number|object) => void} handler
 */
export function registerNativeMediaCommands(handler) {
  // 命名为 __hutao 前缀：原生侧 Bridge.eval 硬编码调用同名全局函数
  window.__hutaoMediaCmd = (cmd, arg) => {
    try {
      handler(cmd, arg)
    } catch {
      // 命令执行失败（如当前无歌曲）：静默丢弃，避免影响网页运行
    }
  }
}

/** 卸载命令入口，组件销毁时调用，防止残留回调引用已销毁的 store */
export function unregisterNativeMediaCommands() {
  delete window.__hutaoMediaCmd
}

// ==================== 网页版：耳机/蓝牙断开兜底 ====================
//
// 浏览器没有「耳机拔出」标准事件，唯一可用信号是 navigator.mediaDevices 的
// devicechange（音频输出设备增删）。Android App 内不走这里：原生插件监听
// ACTION_AUDIO_BECOMING_NOISY / HEADSET_PLUG / AudioDeviceCallback，更准也更可靠。
//
// 为避免误暂停，只在下面两个条件同时成立时才回调：
//   1) 基线里记录到的某个「外接输出设备」从设备列表消失；
//   2) 复查时列表里已没有任何外接输出设备（说明不是切换到另一副耳机）。
// 首次枚举只建立基线，不触发；插上耳机（设备增加）也绝不触发。

// 有 label 时用来识别外接输出；label 不可用（未授权）时退化为按设备数量变化判断
const EXTERNAL_OUTPUT_LABEL = /headphone|headset|earphone|airpod|buds|bluetooth|耳机|蓝牙|耳麦|usb|hdmi|displayport|外接|外置|音箱|音响/i

function isVirtualOutput(device) {
  const id = device && device.deviceId
  return !id || id === 'default' || id === 'communications'
}

function collectOutputs(devices) {
  return (devices || []).filter(d => d && d.kind === 'audiooutput' && !isVirtualOutput(d))
}

/**
 * 注册网页版「外接音频输出被拔掉」监听，返回卸载函数。
 * 浏览器不给设备名权限时 deviceId 也可能为空，此时该兜底自动失效（不会误暂停），
 * 但桌面 Chrome / Edge 在拔出耳机时通常会触发 devicechange，能覆盖主要场景。
 * @param {() => void} handler 检测到断开时调用（由 PlayerBar 执行暂停）
 */
export function watchWebAudioOutputDisconnect(handler) {
  // App 内交给原生处理：避免 WebView 的 devicechange 与原生命令重复派发、
  // 也避免 WebView 里设备列表不全造成误暂停。
  // 用「是否原生平台」判断而非插件是否就绪：冷启动时插件可能尚未注册完。
  const cap = typeof window !== 'undefined' ? window.Capacitor : null
  const nativePlatform = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())
  if (nativePlatform || isNativeApp() || typeof navigator === 'undefined') return () => {}
  const md = navigator.mediaDevices
  if (!md || typeof md.enumerateDevices !== 'function'
      || typeof md.addEventListener !== 'function') return () => {}

  let baseline = null
  let disposed = false
  let checkTimer = null

  async function snapshot() {
    const outputs = collectOutputs(await md.enumerateDevices())
    const externalIds = new Set()
    let hasLabel = false
    for (const d of outputs) {
      const label = (d.label || '').trim()
      if (label) hasLabel = true
      if (label && EXTERNAL_OUTPUT_LABEL.test(label)) externalIds.add(d.deviceId)
    }
    return {
      ids: new Set(outputs.map(d => d.deviceId)),
      externalIds,
      hasLabel,
      count: outputs.length
    }
  }

  function onDeviceChange() {
    if (disposed) return
    clearTimeout(checkTimer)
    // 去抖：蓝牙断开常伴随默认设备切换，devicechange 会连续触发多次
    checkTimer = setTimeout(async () => {
      if (disposed) return
      let current
      try {
        current = await snapshot()
      } catch {
        return // 枚举失败（无权限/非安全上下文）：不猜测，保持现状
      }
      if (disposed) return
      if (!baseline) {
        baseline = current
        return
      }
      let disconnected = false
      if (baseline.hasLabel && current.hasLabel) {
        // 明确识别到某个外接输出被移除，且现在没有任何外接输出了
        const removedExternal = [...baseline.externalIds].some(id => !current.ids.has(id))
        disconnected = removedExternal && current.externalIds.size === 0
      } else if (!baseline.hasLabel && !current.hasLabel) {
        // 无设备名：退化为「具体输出设备减少且只剩内置扬声器一个」
        const removed = [...baseline.ids].some(id => !current.ids.has(id))
        disconnected = removed && current.count <= 1
      }
      baseline = current
      if (disconnected) {
        try { handler() } catch { /* 兜底回调异常不影响页面 */ }
      }
    }, 250)
  }

  // 首次枚举只建立基线：注册时不能把「当前本来就没插耳机」当成刚断开
  snapshot().then(s => { if (!disposed) baseline = s }).catch(() => {})
  md.addEventListener('devicechange', onDeviceChange)

  return () => {
    disposed = true
    clearTimeout(checkTimer)
    md.removeEventListener('devicechange', onDeviceChange)
  }
}

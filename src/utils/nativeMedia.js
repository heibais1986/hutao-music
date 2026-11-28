// 原生播控桥接：把网页播放状态推给 Android 通知栏控制条，并接收通知按钮的命令。
//
// 为什么需要单独一个模块：
// Capacitor 的 WebView 不会把 navigator.mediaSession 接到 Android 平台的 MediaSession，
// 所以网页里设置的锁屏信息不会变成通知栏里「正在播放 + 播放/暂停/上一首/下一首」的控制条。
// 原生侧由 com.hutao.music.MusicControlPlugin 提供 updateState（推送状态）与 stop（收起通知），
// 并用 Bridge.eval 调用这里的 window.__hutaoMediaCmd 把按钮点击送回网页。
//
// 网页版（浏览器）里 window.Capacitor 不存在，所有方法退化为空操作，不影响播放。

// 取原生插件代理：非原生环境或插件未注册时返回 null
function plugin() {
  const cap = window.Capacitor
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null
  return (cap.Plugins && cap.Plugins.MusicControl) || null
}

// 是否运行在原生 App 内（前端据此决定要不要通知前台服务）
export function isNativeApp() {
  return !!plugin()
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
  const title = s.title || ''
  const artist = s.artist || ''
  const album = s.album || ''
  // 时长只有正有限值才有意义；NaN/Infinity 传过去会让系统显示离谱总时长
  const duration = Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 0
  // 原子岛开关纳入签名：用户在设置面板里切换后要立刻生效，不能等节流窗口
  const superx = superxEnabled()
  // 签名不含进度：播放中进度每秒变化，纳入会导致通知每秒重建
  // 结束态也纳入签名：必须突破进度节流，立即把状态栏图标和系统媒体会话切到停止态
  const signature = `${title}|${artist}|${album}|${cover}|${playing}|${ended}|${duration}|${superx}`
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
    position: Number(s.position) || 0,
    duration,
    superxEnabled: superx
  }).catch(() => {})
}

// 播放/主动暂停时申请或释放原生音频焦点；返回值 granted 表示可立即播放，delayed 表示等待系统回调
export function nativeSetPlaybackActive(active) {
  const p = plugin()
  if (!p || typeof p.setPlaybackActive !== 'function') return Promise.resolve({ granted: true, delayed: false })
  return p.setPlaybackActive({ active: !!active }).catch(() => ({ granted: false, delayed: false }))
}

// 查询是否有其他应用正在播放媒体音频（自动续播前的安全检查，见原生插件同名方法注释）
export function nativeIsOtherAppPlaying() {
  const p = plugin()
  if (!p || typeof p.isOtherAppPlaying !== 'function') return Promise.resolve({ playing: false })
  return p.isOtherAppPlaying().catch(() => ({ playing: false }))
}

// 启动原生"等待打断方结束"看门狗：切后台后 JS 定时器被 Chromium 强力节流，
// 由原生 Handler 每秒查询系统播放状态，对方结束并静默 5 秒后派发恢复回调。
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
 * 注册原生 → 网页的命令入口（通知按钮 / 锁屏 / 线控 / 音频焦点变化）。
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

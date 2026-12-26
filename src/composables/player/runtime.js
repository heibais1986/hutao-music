// 播放器运行时上下文：把原本散落在 PlayerBar.vue 里的共享状态与跨模块调用收口到一处。
// s = 非响应式内部标记（切歌世代、焦点/续播意图等），ui = 模板与各 composable 共用的响应式状态，
// api = 跨模块方法注册表（各 useXxx 组装时挂上自己的函数，避免循环 import）。
import { ref } from 'vue'

/**
 * 创建播放器共享运行时。
 * @param store Pinia 播放器 store
 * @returns {{ store, s, ui, api }} 运行时对象
 */
export function createPlayerRuntime(store) {
  // 共享内部标记：都是高频读写的运行时状态，不进 ref，避免无谓的响应式开销
  // 【修复】不缓存「焦点是否只是临时丢失」的标记（删除了原来的 nativeFocusTransient）：
  // 插件自己的焦点请求只在起播窗口内存在，稳定播放期间焦点条目由 Chromium 持有，
  // 它收到的 LOSS 与「这次 pause 是不是永久性打断」并无对应关系；起播瞬间被暂停时
  // 这种标记会被误置为「永久丢失」并一直残留，之后每次真实中断都被判为不续播。
  // 是否续播统一在 pause 事件里按系统真实播放状态（isOtherAppPlaying）门控决定。
  const s = {
    audio: null,
    // 慢请求返回时用户可能已切到其他歌/歌单；每次加载递增令牌，await 后校验令牌已变即丢弃过期结果。
    loadSeq: 0,
    resumeAfterInterruption: false,
    // 【1.7.2】正在等待系统归还焦点：既包括被打断后的自动续播，也包括用户手动点播放
    // 却被系统延迟授予的情况。原实现只在续播场景挂兜底重试，手动点播放遇到延迟获焦时
    // 没人再问一次，而系统排队中的延迟请求可能早已失效（对方重新申请焦点会把它顶掉），
    // 于是永远等不到 AUDIOFOCUS_GAIN，表现为「点了播放没反应，必须切回 App」。
    waitingForFocus: false,
    // 原生音频焦点是否允许发声；网页端没有该桥接时恒为 true
    nativeAudioFocusGranted: true,
    // 焦点回调可能早于 Plugin Promise 返回：用序号丢弃过时的获焦结果，避免把已归还的焦点误置为 false
    nativeFocusRequestSeq: 0,
    // 通知栏/锁屏显式播放后的短窗口：原生插件与 WebView 里的 Chromium 是两个独立焦点
    // 客户端，起播瞬间的焦点交接可能让刚 play 的媒体立刻收到一次 pause。这里只允许
    // 一次「系统里没有其他应用在出声」的安全重试，不覆盖耳机断开、来电等真实暂停；
    // 重试条件不满足时按普通中断处理（见 onAudioPause）。
    explicitPlayUntil: 0,
    explicitPlayRetried: false,
    resumeRetryAttempt: 0,
    // 首次用户手势（click/touchstart 捕获阶段）内同步处理：
    // 1) 若用户开启频谱 → 此刻创建 AudioContext 并接入（手势内创建默认为 running，频谱才有数据，不静音）；
    // 2) 若创建/恢复失败（部分 Android WebView 不支持）→ 不接管，音频继续原生直出，保证一定有声音
    graphEnabled: false,
    // 1.0.8 直连加速：优先用后端返回的 CDN 直链（秒开），并记下同源代理地址作回退。
    // fallbackProxyUrl 非空 = 当前 src 是直链且尚未回退过；回退一次后置空避免死循环
    fallbackProxyUrl: '',
    // 回退地址所属的切歌世代：换歌后旧直链的报错不得触发新歌曲的回退/跳过
    fallbackSeq: 0,
    // 焦点恢复后的稳定确认定时器：音频引擎与中断续播模块共用，挂到 s 避免跨模块引用报错
    resumeStableTimer: null
  }
  // 模板与多个 composable 都要读写的响应式状态
  const ui = {
    downloadUrl: ref(''),
    // 播放条LED频谱开关，持久化到 localStorage
    showSpectrum: ref(localStorage.getItem('playerSpectrum') !== 'off'),
    quality: ref(localStorage.getItem('playQuality') || 'standard'),
    // 当前歌曲实际可用的音质档位（播放时探测得到），没有的音质不显示在菜单里
    availableQualities: ref(['standard']),
    playFailedToast: ref(false),
    // 当前歌曲是否已收藏：useAudioEngine 切歌时同步，usePlayerActions 与模板读写
    isFav: ref(false)
  }
  // 跨模块方法注册表：组装完成后所有键必定就绪
  const api = {}
  return { store, s, ui, api, router: null, route: null }
}

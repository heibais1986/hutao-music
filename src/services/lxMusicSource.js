// lx 音源 App 内直连版：加载「轻量音源」脚本并在 App 内执行，
// 播放地址解析不再依赖 Cloudflare Worker 可达性。
//
// 工作方式：
// - 脚本来源（按优先级）：Worker 镜像（每日 0 点定时从 pdone/lx-music-source
//   更新入库，最稳）→ gh-proxy 加速镜像 → GitHub 原始地址；
// - 本地缓存脚本到 localStorage（约 25KB），每 20 小时刷新一次，
//   "每天 0 点定时更新"通过启动时按过期判断刷新自然实现；
// - 执行环境只暴露 lx 运行时垫片（CapacitorHttp 实现 request，
//   无 CORS 限制），不暴露应用内部对象；
// - 该源已人工通读审查（MIT、无 eval、网络请求全部经垫片），
//   且上游由社区持续维护——上游接口失效后脚本会更新，我们跟随更新。
//
// 覆盖范围：QQ音乐(tx)/网易云音乐(wy)/酷狗音乐(kg)/酷我音乐(kw)，
// 多线路并发取链 + 音频头校验（详见 qingliang 源码）。
import { isNativePlatform } from '../utils/nativeMedia'
// 占位音频黑名单：App 端只做同步判断，避免 WebView 跨域 Range 请求被 CORS 拦截；
// 服务端 / Worker 会再做一次体积校验
import { isKnownPlaceholderUrl } from '../../server/services/lxAudioVerify.js'

const SCRIPT_URLS = [
  '{origin}/api/lx-source/script', // Worker/D1 镜像（每日定时更新）
  'https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/qingliang/latest.js',
  'https://raw.githubusercontent.com/pdone/lx-music-source/main/qingliang/latest.js'
]
const CACHE_KEY = 'lxSourceScriptCache'
// 20 小时过期：跨过每天 0 点后的首次启动会自动刷新，实现"每天 0 点定时更新"
const SCRIPT_TTL_MS = 20 * 60 * 60 * 1000
const RESOLVE_TIMEOUT_MS = 15000

// 平台名 → lx 音源的 source 键（qingliang 支持 tx/wy/kg/kw 四平台）
const PLATFORM_TO_LX = {
  'QQ音乐': 'tx',
  '网易云音乐': 'wy',
  '酷狗音乐': 'kg',
  '酷我音乐': 'kw'
}

// 音质档位 → lx 音质的 type 值
const QUALITY_TO_LX = { standard: '128k', high: '320k', lossless: 'flac' }

let scriptMeta = null // { name, version, fetchedAt }
let runtime = null // { resolve, key }

// ========== 脚本获取与缓存 ==========

function readCachedScript() {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed?.script) return null
    return parsed
  } catch { return null }
}

function writeCachedScript(entry) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(entry)) } catch { /* 存储失败不致命 */ }
}

// 校验脚本内容是否像有效的 lx 音源（与 worker 端 validateScript 一致）
function validateScript(script) {
  if (typeof script !== 'string' || script.length < 1024 || script.length > 300 * 1024) return null
  if (!script.includes('globalThis.lx') || !script.includes('EVENT_NAMES') || !script.includes('musicUrl')) return null
  const name = (script.match(/@name\s+([^\r\n*]+)/) || [])[1]?.trim() || 'qingliang'
  const version = (script.match(/@version\s+([^\r\n*]+)/) || [])[1]?.trim() || ''
  return { script, name, version }
}

// 从单个地址拉取脚本文本并校验
async function fetchScriptFrom(url) {
  const res = await fetch(url, { signal: timeoutSignal(20000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const script = await res.text()
  const valid = validateScript(script)
  if (!valid) throw new Error('脚本校验未通过')
  return valid
}

// 生成超时信号：AbortSignal.timeout 在 Safari 16（iOS 16）之前不存在，
// 直接调用会抛 TypeError 让整条拉取链失败，所以老系统上退化为「不带超时」。
function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  return undefined
}

// 确保音源脚本就绪：本地缓存未过期直接用；过期或缺失时按
// Worker 镜像 → gh-proxy 镜像 → GitHub 原始地址 的顺序刷新
export async function ensureLxSource(force = false) {
  if (!isNativePlatform()) return null
  const cached = readCachedScript()
  if (cached && !force && Date.now() - cached.fetchedAt < SCRIPT_TTL_MS) {
    scriptMeta = cached
    return cached
  }
  const origin = (import.meta.env.VITE_API_BASE || '') || 'http://127.0.0.1:3001'
  for (const tpl of SCRIPT_URLS) {
    const url = tpl.replace('{origin}', origin)
    try {
      const valid = await fetchScriptFrom(url)
      scriptMeta = { ...valid, fetchedAt: Date.now() }
      writeCachedScript(scriptMeta)
      runtime = null // 脚本变更后重建运行时
      return scriptMeta
    } catch (e) {
      console.warn(`lx 音源脚本拉取失败(${url.slice(0, 40)}…):`, e.message)
    }
  }
  // 全部拉取失败：退回本地缓存（可能过期但大概率仍可用）
  if (cached) {
    scriptMeta = cached
    return cached
  }
  return null
}

// 应用启动时调用：脚本过期则后台刷新（不阻塞启动，失败静默）
export function refreshLxSourceInBackground() {
  if (!isNativePlatform()) return
  const cached = readCachedScript()
  if (!cached || Date.now() - cached.fetchedAt > SCRIPT_TTL_MS) {
    ensureLxSource(true).catch(() => {})
  }
}

// ========== lx 运行时垫片 + 执行 ==========

// lx.request 的 CapacitorHttp 实现：无 CORS 限制，
// 回调协议与 lx-music 一致 callback(error, { statusCode, headers, body }, body)
function capRequest(url, options = {}, callback) {
  try {
    const cap = window.Capacitor?.Plugins?.CapacitorHttp
    if (!cap) throw new Error('CapacitorHttp 不可用')
    const req = cap.request({
      url,
      method: options.method || 'GET',
      headers: options.headers || {},
      data: options.method !== 'GET' && options.body !== undefined ? options.body : undefined,
      readAs: 'text'
    })
    // 原生请求不支持中断，超时用竞速实现（后续流程由源脚本的 ctx.stop() 管理）
    const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 15000
    Promise.race([
      req,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeout))
    ]).then((res) => {
      // CapacitorHttp 会按 content-type 自动解析 JSON；脚本内的 json() 兼容对象与字符串
      callback(null, {
        statusCode: res.status,
        headers: res.headers || {},
        body: typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
      }, typeof res.data === 'string' ? res.data : JSON.stringify(res.data))
    }).catch((e) => callback(e))
    return () => { /* CapacitorHttp 无中断能力，超时竞速兜底 */ }
  } catch (e) {
    setTimeout(() => callback(e), 0)
    return () => {}
  }
}

// 初始化 lx 运行时：设置垫片、执行脚本、捕获解析处理器
function initRuntime(script, version) {
  const handlers = {}
  const sent = []
  const EVENT_NAMES = {
    request: '__lx_request__',
    inited: '__lx_inited__',
    updateAlert: '__lx_update_alert__',
    status: '__lx_status__'
  }
  const lx = {
    version: '2.0.0',
    EVENT_NAMES,
    env: { version: '2.0.0' },
    on(event, handler) { handlers[event] = handler },
    send(event, data) { sent.push({ event, data }) },
    request: capRequest,
    currentScriptInfo: { name: 'qingliang', version }
  }
  // App 内频谱走模拟数据（spectrum.js IS_WEBVIEW），WebAudio 不接管，
  // 因此无需注入任何真实网络/音频能力给源脚本，垫片面保持最小
  globalThis.lx = lx
  globalThis.__QINGLIU_CONFIG__ = {
    // 移动网络下适当放宽各线路超时（源脚本默认 3 秒偏紧，多线路并发可容忍）
    requestTimeoutMs: 6000,
    headTimeoutMs: 4000,
    totalTimeoutMs: 12000,
    maxHttpRequests: 6,
    maxResolverJobs: 3
  }
  try {
    new Function(script)()
  } finally {
    delete globalThis.lx
    delete globalThis.__QINGLIU_CONFIG__
  }
  const requestHandler = handlers[EVENT_NAMES.request]
  if (typeof requestHandler !== 'function') throw new Error('音源脚本未注册请求处理器')
  return {
    resolve(source, musicInfo, quality) {
      return Promise.resolve(requestHandler({
        action: 'musicUrl',
        source,
        info: { musicInfo, type: quality }
      }))
    },
    inited: sent.find(s => s.event === EVENT_NAMES.inited)?.data || null
  }
}

function getRuntime() {
  if (runtime) return runtime
  if (!scriptMeta) return null
  const rt = initRuntime(scriptMeta.script, scriptMeta.version)
  runtime = {
    key: scriptMeta.version + ':' + scriptMeta.fetchedAt,
    resolve: rt.resolve
  }
  return runtime
}

/**
 * 通过 lx 音源解析播放地址。仅支持 QQ/网易/酷狗/酷我四平台。
 * @param {object} p { platform(平台名), platformId, mid, mediaMid, copyrightId,
 *                    title, artist, album, durationMs, quality }
 * @returns {Promise<string|null>} 直链 URL；未就绪/不支持平台/解析失败返回 null
 */
export async function resolveViaLxSource(p) {
  const platformKey = PLATFORM_TO_LX[p.platform]
  if (!platformKey || !isNativePlatform()) return null
  await ensureLxSource()
  const rt = getRuntime()
  if (!rt) return null

  // musicInfo 字段对齐 lx 音源的读取习惯（getId 按平台取 ID 字段，
  // name/singer/album/interval 供同曲换源匹配使用）
  const musicInfo = {
    songmid: p.platformId,
    mid: p.platformId,
    id: p.platformId,
    hash: platformKey === 'kg' ? p.platformId : '',
    rid: platformKey === 'kw' ? String(p.platformId || '').replace(/^MUSIC_/, '') : '',
    copyrightId: p.copyrightId || '',
    albumId: '',
    name: p.title || '',
    songname: p.title || '',
    songName: p.title || '',
    singer: p.artist || '',
    artist: p.artist || '',
    album: p.album || '',
    albumName: p.album || '',
    interval: p.durationMs ? Math.round(p.durationMs / 1000) : 0
  }
  const quality = QUALITY_TO_LX[p.quality] || '128k'
  const resolve = Promise.race([
    Promise.resolve(rt.resolve(platformKey, musicInfo, quality)),
    new Promise((_, reject) => setTimeout(() => reject(new Error('lx 音源解析超时')), RESOLVE_TIMEOUT_MS))
  ])
  const url = await resolve
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  // 音源解析失败时回落的固定占位音频会让播放器「放错歌」，命中黑名单直接丢弃，
  // 由上层继续回退到服务端解析链
  if (isKnownPlaceholderUrl(url)) return null
  return url
}

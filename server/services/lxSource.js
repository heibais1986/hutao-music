// lx 社区音源（Node/Express 版）：与 Worker、App 直连层能力对齐。
// 官方接口与第三方解析链都拿不到地址时，执行社区维护的「轻量音源」脚本取链。
//
// 为什么需要它：第三方公共解析接口经常集体失效（2026-11-30 实测 12 条线路仅剩
// xunhuisi 可用），单点依赖很容易再次导致 VIP 歌曲整体无法播放；而
// pdone/lx-music-source 的 qingliang 脚本由社区持续维护，多线路并发取链，
// 上游接口失效后会自动更新。Worker 与 App 已接入，这里补齐 Node 版。
//
// 安全边界（与 Worker / App 一致）：
// - 脚本版本固定在 shared/lx-source-pin.js（commit + SHA-256），只拉取固定版，
//   哈希校验通过才使用；不再自动跟随上游 main，也不用 gh-proxy 等镜像；
// - 垫片只提供 lx.request/on/send，但脚本仍能触及 globalThis 与 fetch，
//   真正的边界是固定版本 + 哈希校验，而不是垫片本身；
// - 每次执行完立即从 globalThis 移除注入对象，且不缓存脚本中的任何外部状态。

// 拦截音源回落的固定占位音频（详见 lxAudioVerify.js）
import { isRealAudioUrl } from './lxAudioVerify.js'
// 固定版脚本的地址与哈希校验，三端共用同一份（升级流程见该文件注释）
import { LX_PIN_URL, isPinnedLxScript } from '../../shared/lx-source-pin.js'

// 只从固定 commit 的原始地址拉取（内容不可变且有哈希兜底）
const SOURCE_URLS = [LX_PIN_URL]
const SCRIPT_TTL_MS = 20 * 60 * 60 * 1000 // 20 小时：到期后重新拉取固定版并校验哈希
const RESOLVE_TIMEOUT_MS = 15000
const MIN_SCRIPT_SIZE = 1024
const MAX_SCRIPT_SIZE = 300 * 1024

// 平台名 → lx 音源的 source 键（qingliang 支持 tx/wy/kg/kw 四平台）
const PLATFORM_TO_LX = {
  'QQ音乐': 'tx',
  '网易云音乐': 'wy',
  '酷狗音乐': 'kg',
  '酷我音乐': 'kw'
}
// 音质档位 → lx 音质的 type 值
const QUALITY_TO_LX = { standard: '128k', high: '320k', lossless: 'flac' }

let cachedSource = null // { script, version, name, fetchedAt }
let cachedRuntime = null // { key, resolve }

// 校验脚本是否为固定版（哈希一致 + 大小 + 特征标记），返回元信息或 null
async function validateScript(script) {
  if (typeof script !== 'string' || script.length < MIN_SCRIPT_SIZE || script.length > MAX_SCRIPT_SIZE) return null
  if (!await isPinnedLxScript(script)) return null
  if (!script.includes('globalThis.lx') || !script.includes('EVENT_NAMES') || !script.includes('musicUrl')) return null
  const name = (script.match(/@name\s+([^\r\n*]+)/) || [])[1]?.trim() || 'qingliang'
  const version = (script.match(/@version\s+([^\r\n*]+)/) || [])[1]?.trim() || ''
  return { script, name, version }
}

// 确保音源脚本就绪：缓存未过期直接用，否则从固定 commit 地址重新拉取并校验哈希。
// 参数：force - 是否强制刷新；返回脚本文稿元信息或 null（全部拉取失败时退回旧缓存）
async function ensureLxSource(force = false) {
  if (cachedSource && !force && Date.now() - cachedSource.fetchedAt < SCRIPT_TTL_MS) return cachedSource
  for (const url of SOURCE_URLS) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
      if (!res.ok) continue
      const valid = await validateScript(await res.text())
      if (!valid) continue
      cachedSource = { ...valid, fetchedAt: Date.now() }
      cachedRuntime = null // 脚本变更后重建运行时
      return cachedSource
    } catch (e) {
      console.warn(`[lx] 音源脚本拉取失败(${url.slice(0, 40)}…):`, e.message)
    }
  }
  // 拉取全失败时保留旧版本（可能过期但大概率仍可用），避免一次网络抖动就失去兜底
  return cachedSource
}

// 创建 lx 运行时垫片：实现源脚本用到的最小 API 面。
// request 回调协议与 lx-music 一致：callback(error, { statusCode, headers, body }, body)，
// 返回取消函数供源脚本中断超时请求；底层用 Node 原生 fetch，无额外依赖。
function createLxShim() {
  const handlers = {}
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
    send() {},
    request(url, options = {}, callback) {
      const controller = new AbortController()
      const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 15000
      const timer = setTimeout(() => controller.abort(), timeout)
      fetch(url, {
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body !== undefined && options.method !== 'GET' ? options.body : undefined,
        redirect: 'follow',
        signal: controller.signal
      }).then(async (res) => {
        clearTimeout(timer)
        const text = await res.text()
        callback(null, { statusCode: res.status, headers: Object.fromEntries(res.headers.entries()), body: text }, text)
      }).catch((e) => {
        clearTimeout(timer)
        callback(e)
      })
      return () => {
        clearTimeout(timer)
        try { controller.abort() } catch { /* 已完成的请求忽略 */ }
      }
    },
    utils: {}
  }
  return { lx, handlers, EVENT_NAMES }
}

// 在隔离作用域内执行源脚本并捕获解析入口。
// 参数：script - 脚本文本；version - 版本号；返回 { resolve(source, musicInfo, quality) }
function initRuntime(script, version) {
  const { lx, handlers, EVENT_NAMES } = createLxShim()
  globalThis.lx = lx
  globalThis.__QINGLIU_CONFIG__ = {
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
    key: version,
    resolve(source, musicInfo, quality) {
      return requestHandler({ action: 'musicUrl', source, info: { musicInfo, type: quality } })
    }
  }
}

/**
 * 通过 lx 音源解析播放地址，仅支持 QQ/网易/酷狗/酷我四平台。
 * @param {object} p { platform(平台名), id, mid, mediaMid, copyrightId, contentId,
 *                     quality('standard'|'high'|'lossless') }
 * @returns {Promise<string|null>} 音频直链；不支持平台/脚本未就绪/解析失败返回 null
 */
export async function resolveViaLxSource(p) {
  const platformKey = PLATFORM_TO_LX[p.platform]
  if (!platformKey) return null
  const source = await ensureLxSource()
  if (!source) return null

  if (!cachedRuntime || cachedRuntime.key !== source.version + ':' + source.fetchedAt) {
    cachedRuntime = initRuntime(source.script, source.version)
  }

  // 歌曲名/歌手/时长由路由层透传，供音源「同曲换源」匹配使用；
  // 早期版本这些字段恒为空，音源会按空名称搜索并命中与歌曲无关的兜底音频
  const durationSec = Number(p.durationMs) > 0 ? Math.round(Number(p.durationMs) / 1000) : 0
  // musicInfo 字段对齐 lx 音源的读取习惯（getId 按平台取 ID 字段）
  const musicInfo = {
    songmid: p.mid || p.id,
    mid: p.mid || p.id,
    id: p.id,
    hash: platformKey === 'kg' ? p.id : '',
    rid: platformKey === 'kw' ? String(p.id || '').replace(/^MUSIC_/, '') : '',
    copyrightId: p.copyrightId || '',
    albumId: '',
    name: p.title || '', songname: p.title || '', songName: p.title || '',
    singer: p.artist || '', artist: p.artist || '',
    album: p.album || '', albumName: p.album || '',
    interval: durationSec
  }
  try {
    const url = await Promise.race([
      Promise.resolve(cachedRuntime.resolve(platformKey, musicInfo, QUALITY_TO_LX[p.quality] || '128k')),
      new Promise((_, reject) => setTimeout(() => reject(new Error('lx 音源解析超时')), RESOLVE_TIMEOUT_MS))
    ])
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
    // 音源解析失败时会回落到固定占位音频（约 171KB 的提示音），
    // 校验不通过就返回 null，让前端提示「无法获取」，而不是播放错误内容
    if (!await isRealAudioUrl(url, durationSec)) {
      console.warn('[lx] 丢弃占位/短音频:', url.slice(0, 90))
      return null
    }
    return url
  } catch (e) {
    console.warn('[lx] 解析失败:', e.message)
    return null
  }
}

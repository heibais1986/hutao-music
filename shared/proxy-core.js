// 图片/音频防盗链代理的同构核心：Node（Express）与 Worker（Hono）共用。
//
// 为什么收紧：旧实现接受任意 URL 并原样透传状态、Content-Type 与响应体，
// 等于一个开放代理——可被用来探测内网（Node 版）、借本站域名托管任意内容、
// 白嫖带宽。现在只允许已知音乐平台 CDN 的域名后缀，并复用云端音频固化
// 已有的 SSRF 校验（validateSourceUrl），重定向逐跳复检，另加超时与体积上限。
//
// 代价：第三方解析线路偶尔返回白名单外 CDN 的直链，这类地址走代理会失败；
// 前端优先直连 directUrl，代理只是回退，所以影响面有限。确需放行新域名时，
// 优先把后缀加进下面的清单；临时放行可用环境变量 PROXY_EXTRA_HOSTS
// （逗号分隔的域名后缀，Node 读 process.env、Worker 读 vars）。

import { validateSourceUrl } from './audio-core.js'

// 已知平台 CDN 域名后缀（按后缀匹配，含其全部子域名）
export const PROXY_ALLOWED_SUFFIXES = [
  // 网易云音乐（音频与封面）
  'music.126.net',
  // QQ 音乐（音频与封面）
  'stream.qqmusic.qq.com',
  'gtimg.cn',
  // B站（封面、音频 CDN 与其镜像）
  'hdslb.com',
  'bilivideo.com',
  'bilivideo.cn',
  'akamaized.net',
  // 酷狗 / 酷我 / 咪咕
  'kugou.com',
  'kuwo.cn',
  'migu.cn',
  // 抖音 / 汽水（音频、封面与字节系 CDN）
  'douyinvod.com',
  'douyinpic.com',
  'bytecdn.cn',
  'byteimg.com',
  'amemv.com',
  'snssdk.com'
]

// 代理响应体积上限：图片 10 MB 足够封面；音频 100 MB 覆盖无损单曲，
// 超出基本是被当作通用文件代理滥用。流式响应只能在上游声明
// Content-Length 时预检，未声明时靠类型白名单与超时兜底。
export const PROXY_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const PROXY_AUDIO_MAX_BYTES = 100 * 1024 * 1024
// 等待上游响应头的超时（毫秒）：只约束建连与首字节，流式传输本身不限时，
// 否则长音频播到一半会被自己的超时掐断
export const PROXY_HEADER_TIMEOUT_MS = 15000
const MAX_REDIRECTS = 3

// 解析 PROXY_EXTRA_HOSTS 环境变量为后缀数组。参数：raw - 原始字符串，可为空。
export function parseExtraHosts(raw) {
  return String(raw || '')
    .split(',')
    .map(s => s.trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, ''))
    .filter(Boolean)
}

// 判断主机名是否在白名单内。参数：host - 主机名；extraHosts - 额外后缀数组。
export function isAllowedProxyHost(host, extraHosts = []) {
  const h = String(host || '').toLowerCase()
  if (!h) return false
  return [...PROXY_ALLOWED_SUFFIXES, ...extraHosts]
    .some(suffix => h === suffix || h.endsWith(`.${suffix}`))
}

// 校验待代理的地址：SSRF 校验 + 域名白名单，两关都过才放行。
// 参数：raw - 前端提交的 URL（可为协议相对地址）；extraHosts - 额外后缀数组。
// 返回 { url, error }，error 非空表示应拒绝（调用方回 403）。
export function validateProxyUrl(raw, extraHosts = []) {
  let target = String(raw || '').trim()
  // B站等来源的封面常是协议相对地址（//i0.hdslb.com/...），补全协议后再校验
  if (target.startsWith('//')) target = `https:${target}`
  const check = validateSourceUrl(target)
  if (check.error) return { url: '', error: check.error }
  let host = ''
  try { host = new URL(check.url).hostname } catch { return { url: '', error: '源地址格式不正确' } }
  if (!isAllowedProxyHost(host, extraHosts)) {
    return { url: '', error: `代理域名不在白名单内：${host}` }
  }
  return { url: check.url, error: '' }
}

/**
 * 抓取代理目标：逐跳校验重定向、响应头超时、体积预检。
 * 参数：rawUrl - 待代理地址；options.headers - 转发给上游的请求头；
 *       options.extraHosts - 额外白名单后缀；options.maxBytes - 体积上限；
 *       options.signal - 调用方取消信号（客户端断开时中止上游请求）。
 * 返回上游 Response（body 未消费，调用方流式转发）；校验失败抛带 status 的 Error。
 */
export async function fetchProxyTarget(rawUrl, { headers = {}, extraHosts = [], maxBytes = 0, signal } = {}) {
  let current = rawUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateProxyUrl(current, extraHosts)
    if (check.error) {
      throw Object.assign(new Error(check.error), { status: 403 })
    }
    // 响应头超时与调用方取消合并：任一触发都中止本次上游请求
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROXY_HEADER_TIMEOUT_MS)
    const onAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    let res
    try {
      res = await fetch(check.url, { headers, redirect: 'manual', signal: controller.signal })
    } catch (e) {
      throw Object.assign(new Error(`上游请求失败：${e.message || '网络异常'}`), { status: 502 })
    } finally {
      // 已拿到响应头（或已失败）：解除超时，后续流式传输不再受它约束；
      // 调用方取消的监听保留到 body 消费完由其自行处理，这里只摘超时
      clearTimeout(timer)
      if (signal) signal.removeEventListener?.('abort', onAbort)
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      // 重定向目标在下一跳重新过 SSRF + 白名单校验，防止 302 跳去内网或白名单外
      if (hop === MAX_REDIRECTS) {
        throw Object.assign(new Error('上游跳转次数过多'), { status: 502 })
      }
      current = new URL(res.headers.get('location'), check.url).toString()
      // 丢弃本跳响应体，避免连接被未消费的 body 占住
      try { await res.body?.cancel() } catch { /* 取消失败不影响下一跳 */ }
      continue
    }
    if (!res.ok && res.status !== 206) {
      throw Object.assign(new Error(`上游返回 HTTP ${res.status}`), { status: 502 })
    }
    const declared = Number(res.headers.get('content-length') || 0)
    if (maxBytes > 0 && declared > maxBytes) {
      try { await res.body?.cancel() } catch { /* 同上 */ }
      throw Object.assign(new Error('上游内容超过代理体积上限'), { status: 413 })
    }
    return res
  }
  throw Object.assign(new Error('上游跳转次数过多'), { status: 502 })
}

// 校验上游 Content-Type 是否符合代理用途，防止借本站域名托管 HTML 等任意内容。
// 参数：kind - 'image' 或 'audio'；contentType - 上游声明的类型。
// 返回可安全下发的 Content-Type，不符合返回空串（调用方回 502）。
export function allowedProxyContentType(kind, contentType) {
  const t = String(contentType || '').toLowerCase().split(';')[0].trim()
  if (kind === 'image') return t.startsWith('image/') ? t : ''
  // 音频：部分 CDN 把真音频标成 octet-stream，与云端固化的判定口径一致，放行这两类
  if (t.startsWith('audio/') || t === 'application/octet-stream' || t === 'binary/octet-stream') return t
  return ''
}

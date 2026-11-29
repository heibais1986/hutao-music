// axios 兼容垫片（App 版）：复用 worker/src/shims/axios.js 的 fetch 实现，
// 并增加 CapacitorHttp 分支。为什么需要它：把 server/services 的平台适配层
// 直接打进 App 包后，WebView 内直连各平台 API 会被 CORS 拦截（平台 API
// 不带跨域响应头）；CapacitorHttp 走原生 HTTP 完全不受 CORS 限制。
//
// 通过 vite.config.ts 的 alias 把 `import axios from 'axios'` 指向本文件，
// server/services/*.js 业务代码零改动即可在 App 内直连平台接口。
//
// 路由策略：
// - 原生环境 + 绝对地址 → CapacitorHttp（原生网络栈，无 CORS）
// - 相对路径（App 自身 /api 代理）→ 普通 fetch（走 WebView 同源请求）
// - 网页版（无 Capacitor）→ 普通 fetch
//
// 与 worker 版的差异：
// - 不依赖 AbortSignal.timeout：原生 CapacitorHttp 对 signal 的支持不确定，
//   改用 Promise.race 实现超时，行为等价且跨端一致
// - maxRedirects:0 映射为原生 disableRedirects（302 后从 Location 头拿
//   真实音频直链，不下载音频本体），网页版 fetch 路径保留 manual 语义

// 把 config.params 拼接到 URL 上，返回完整请求地址
function buildUrl(url, params) {
  if (!params) return url
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    qs.append(k, String(v))
  }
  const query = qs.toString()
  if (!query) return url
  return url.includes('?') ? `${url}&${query}` : `${url}?${query}`
}

// 超时包装：ms 到点未完成即 reject（底层请求可能仍在跑，但调用方会立刻走失败分支）
function withTimeout(promise, ms) {
  if (!ms) return promise
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout of ${ms}ms exceeded`)), ms))
  ])
}

// 取 CapacitorHttp 插件：仅原生环境存在；网页版返回 null
function getCapacitorHttp() {
  try {
    const cap = typeof window !== 'undefined' ? window.Capacitor : undefined
    if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
      return (cap.Plugins && cap.Plugins.CapacitorHttp) || null
    }
  } catch { /* 非 Capacitor 环境 */ }
  return null
}

// 统一请求入口：method - HTTP 方法；url - 目标地址；config - axios 风格配置对象
async function request(method, url, config = {}) {
  const capHttp = getCapacitorHttp()
  const isAbsolute = /^https?:\/\//i.test(url)

  // 原生环境直连分支：绝对地址全部走 CapacitorHttp。
  // maxRedirects:0 映射为原生 disableRedirects：第三方播放地址解析依赖
  // "请求 302 后从 Location 头拿真实音频直链"，原生 HttpURLConnection
  // 关闭自动跟随即可拿到 302 响应本身（body 为空，不会下载音频本体）。
  if (capHttp && isAbsolute) {
    const headers = { ...(config.headers || {}) }
    let bodyData
    if (config.data !== undefined && method !== 'GET') {
      // URLSearchParams / 字符串按表单/原文发送；普通对象按 JSON 发送并补 Content-Type
      if (config.data instanceof URLSearchParams || typeof config.data === 'string') {
        bodyData = config.data instanceof URLSearchParams ? config.data.toString() : config.data
      } else {
        bodyData = JSON.stringify(config.data)
        headers['Content-Type'] = headers['Content-Type'] || 'application/json'
      }
    }
    const reqOptions = {
      url: buildUrl(url, config.params),
      method,
      headers,
      data: method === 'GET' ? undefined : bodyData
    }
    if (config.maxRedirects === 0) reqOptions.disableRedirects = true
    const nativeRes = await withTimeout(capHttp.request(reqOptions), config.timeout)
    // CapacitorHttp 原生层只按响应 content-type 解析 JSON：
    // 网易云等平台的接口常返回 text/plain 的 JSON（实测 simiSong/榜单接口如此），
    // data 会保持为 JSON 字符串导致业务层读不到字段，这里对字符串做一次解析尝试，
    // 解析失败保持原文（与 worker 垫片"先文本后尝试 JSON.parse"的语义一致）
    let responseData = nativeRes.data
    if (typeof responseData === 'string') {
      try { responseData = JSON.parse(responseData) } catch { /* 非 JSON 保持文本 */ }
    }
    const headerObj = {}
    for (const [k, v] of Object.entries(nativeRes.headers || {})) headerObj[String(k).toLowerCase()] = v
    headerObj.get = (k) => headerObj[String(k).toLowerCase()] ?? null
    const ok = typeof config.validateStatus === 'function'
      ? config.validateStatus(nativeRes.status)
      : nativeRes.status >= 200 && nativeRes.status < 300
    if (!ok) {
      const err = new Error(`Request failed with status code ${nativeRes.status}`)
      err.response = { status: nativeRes.status, data: responseData }
      throw err
    }
    return { data: responseData, status: nativeRes.status, headers: headerObj }
  }

  // 以下为 fetch 实现（网页版 / App 内相对路径 / 手动重定向场景）
  const headers = { ...(config.headers || {}) }
  let body
  if (config.data !== undefined && method !== 'GET') {
    if (config.data instanceof URLSearchParams || typeof config.data === 'string') {
      body = config.data
    } else {
      body = JSON.stringify(config.data)
      headers['Content-Type'] = headers['Content-Type'] || 'application/json'
    }
  }
  const fetchPromise = fetch(buildUrl(url, config.params), {
    method,
    headers,
    body,
    // maxRedirects:0 → 不自动跟随 302，让业务代码从 Location 头拿真实音频直链
    redirect: config.maxRedirects === 0 ? 'manual' : 'follow'
  })
  const res = await withTimeout(fetchPromise, config.timeout)
  // 先读文本再尝试 JSON.parse，而不是 res.json()：
  // 部分 API 声明 text/plain 但内容是 JSON，axios 默认也会强制尝试 JSON 解析
  // 3xx 重定向响应无正文可解析，跳过读取避免把音频字节塞进 data
  let data = ''
  if (res.status < 300 || res.status >= 400) {
    const text = await res.text()
    data = text
    try { data = JSON.parse(text) } catch { /* 非 JSON 保持文本 */ }
  }
  // validateStatus：业务传函数时按其判断成功与否（如 s => s < 400 接受 302），
  // 否则沿用 axios 默认的仅 2xx 成功语义
  const ok = typeof config.validateStatus === 'function'
    ? config.validateStatus(res.status)
    : res.status >= 200 && res.status < 300
  if (!ok) {
    const err = new Error(`Request failed with status code ${res.status}`)
    err.response = { status: res.status, data }
    throw err
  }
  // 返回结构对齐 axios response：业务代码统一解构 data，个别地方读 status
  // headers 转成"小写属性 + get() 方法"的兼容对象，业务代码无需区分运行环境
  const headerObj = {}
  res.headers.forEach((v, k) => { headerObj[k.toLowerCase()] = v })
  headerObj.get = (k) => headerObj[String(k).toLowerCase()] ?? null
  return { data, status: res.status, headers: headerObj }
}

export default {
  get: (url, config) => request('GET', url, config),
  post: (url, data, config = {}) => request('POST', url, { ...config, data }),
}

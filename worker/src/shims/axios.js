// axios 兼容垫片：用全局 fetch 实现 services 里实际用到的 axios 子集。
// 为什么需要它：Workers 环境没有 Node http/https 栈，真 axios 会选错适配器直接报错；
// 通过 wrangler.jsonc 的 alias 把 `import axios from 'axios'` 指向本文件，
// server/services/*.js 业务代码即可零改动跑在 Workers 上。
//
// 覆盖的调用形态（与项目内用法一一对应）：
// - axios.get(url)
// - axios.get(url, { headers, params, timeout, httpsAgent })
// - axios.post(url, object | URLSearchParams [, { headers, timeout }])
// - 响应解构 const { data } = await axios.xxx(...)；bilibili.js 里也用了 res.data
//
// 与真 axios 对齐的行为：
// - 非 2xx 抛错（默认 validateStatus），业务层的 try/catch 依赖该语义做 API 回退
// - 响应体优先按 JSON 解析，解析失败回退原文文本（很多第三方 API 返回伪 JSON 文本）
// - config.params 序列化为查询串；undefined/null 的参数跳过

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

// 统一请求入口：method - HTTP 方法；url - 目标地址；config - axios 风格配置对象
async function request(method, url, config = {}) {
  const headers = { ...(config.headers || {}) }
  let body
  if (config.data !== undefined && method !== 'GET') {
    // URLSearchParams / 字符串原样发送（axios 同款语义：前者自动带表单编码）；
    // 普通对象按 JSON 发送，未显式指定 Content-Type 时补 application/json
    if (config.data instanceof URLSearchParams || typeof config.data === 'string') {
      body = config.data
    } else {
      body = JSON.stringify(config.data)
      headers['Content-Type'] = headers['Content-Type'] || 'application/json'
    }
  }
  const res = await fetch(buildUrl(url, config.params), {
    method,
    headers,
    body,
    // timeout（毫秒）到点中断请求；AbortSignal.timeout 在 Workers 与 Node18+ 均可用
    signal: config.timeout ? AbortSignal.timeout(config.timeout) : undefined
  })
  // 先读文本再尝试 JSON.parse，而不是 res.json()：
  // 部分 API 声明 text/plain 但内容是 JSON，axios 默认也会强制尝试 JSON 解析
  const text = await res.text()
  let data = text
  try { data = JSON.parse(text) } catch { /* 非 JSON 保持文本 */ }
  // 与 axios 默认 validateStatus 一致：仅 2xx 视为成功
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Request failed with status code ${res.status}`)
    err.response = { status: res.status, data }
    throw err
  }
  // 返回结构对齐 axios response：业务代码统一解构 data，个别地方读 status
  return { data, status: res.status, headers: res.headers }
}

export default {
  get: (url, config) => request('GET', url, config),
  post: (url, data, config = {}) => request('POST', url, { ...config, data }),
}

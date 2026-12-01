// 前端账号与云端收藏 API：统一处理 token、错误提示与 401 登录态失效。
// 与 src/services/api.js 使用同一个 VITE_API_BASE，保证网页版与 APK 都指向正确后端。
const API_ORIGIN = import.meta.env.VITE_API_BASE || ''
const API_BASE = `${API_ORIGIN}/api`
const TOKEN_KEY = 'hutao_account_token'

// 401 时由账号 store 注册回调，避免 accountApi 与 store 形成模块循环引用
let unauthorizedHook = null
export function setUnauthorizedHook(fn) {
  unauthorizedHook = typeof fn === 'function' ? fn : null
}

export function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || '' } catch { return '' }
}

export function setToken(token) {
  try { localStorage.setItem(TOKEN_KEY, token) } catch { /* 隐私模式下忽略 */ }
}

export function clearToken() {
  try { localStorage.removeItem(TOKEN_KEY) } catch { /* 忽略 */ }
}

// 导出供音频缓存等模块复用同一套 token 与 401 处理逻辑
export async function request(path, options = {}) {
  const token = getToken()
  const headers = { ...(options.headers || {}) }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers })
  let json = null
  try { json = await res.json() } catch { /* 非 JSON 响应统一按请求失败处理 */ }

  if (res.status === 401 || json?.code === 401) {
    clearToken()
    // 登录/注册接口返回 401 是「用户名或密码错误」，不代表已有会话失效
    if (path !== '/auth/login' && path !== '/auth/register') {
      try { unauthorizedHook?.() } catch { /* 状态清理失败不影响错误提示 */ }
    }
    throw new Error(json?.message || '登录已过期，请重新登录')
  }
  if (!res.ok || !json || json.code !== 200) {
    throw new Error(json?.message || `请求失败（${res.status}）`)
  }
  return json.data
}

function jsonBody(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export async function register(username, password) {
  const data = await request('/auth/register', jsonBody('POST', { username, password }))
  setToken(data.token)
  return data.user
}

export async function login(username, password) {
  const data = await request('/auth/login', jsonBody('POST', { username, password }))
  setToken(data.token)
  return data.user
}

export async function logout() {
  try { await request('/auth/logout', { method: 'POST' }) } catch { /* 网络失败也要清本地登录态 */ }
  clearToken()
}

export async function fetchMe() {
  const data = await request('/auth/me')
  return data.user
}

export async function fetchFavoriteRecords() {
  const data = await request('/favorites')
  return Array.isArray(data.records) ? data.records : []
}

export async function pushFavoriteRecords(records) {
  const data = await request('/favorites', jsonBody('PUT', { records }))
  return Array.isArray(data.records) ? data.records : records
}

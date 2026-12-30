// lx 音源接入：从 github.com/pdone/lx-music-source 拉取社区维护的「轻量音源」
// 脚本存入 D1，播放地址解析时在 Worker 内以 lx 运行时垫片执行该脚本获取直链。
// 脚本版本固定在 shared/lx-source-pin.js（commit + SHA-256），不再每日自动
// 跟随上游 main：远程代码自动更新等于把执行权交给上游仓库与镜像站。
//
// 为什么需要它：第三方公共解析接口（gdstudio 等）经常失效或换域名，写死在
// 代码里会频繁失效；而 lx-music 音源脚本由社区持续维护，上游接口失效后
// 作者会更新脚本。每天跟进一次，等于让 Worker 的"音乐源"自动保鲜。
//
// 选型说明：仓库内 18 个音源中，qingliang（轻量音源）代码未混淆、
// MIT 许可、覆盖 QQ/网易/酷狗/酷我四平台、多线路并发取链并自带
// 音频头校验与限流冷却，且只依赖 lx.request/on/send 三个运行时 API，
// 垫片实现成本最低，故作为首选接入源（其余源为混淆脚本，不执行）。
//
// 安全边界：
// - 只拉取固定 commit 的脚本，SHA-256 与固定值一致才入库、才执行、才下发 App；
// - D1 里若留有旧版（未固定时期自动更新的）脚本，哈希不匹配时拒绝执行，
//   需用带 LX_UPDATE_TOKEN 的 POST /api/lx-source/update 刷新为固定版；
// - 垫片只提供 lx.request/on/send，但脚本仍能触及 globalThis 与 fetch，
//   所以真正的边界是上面的固定版本 + 哈希校验，而不是垫片本身。

// 与 Node 服务端共用占位音频拦截逻辑，避免 Worker 端播放错误内容
import { isRealAudioUrl } from '../../server/services/lxAudioVerify.js'
// 固定版脚本的 commit / 哈希 / 地址，三端共用同一份（升级流程见该文件注释）
import { LX_PIN_URL, LX_PIN_VERSION, LX_PIN_SHA256, isPinnedLxScript } from '../../shared/lx-source-pin.js'

const SOURCE_NAME = 'qingliang'
const SOURCE_LABEL = '轻量音源（四平台多源并行）'
// 只从固定 commit 的原始地址拉取，不再使用 gh-proxy 等镜像（镜像可篡改内容）
const SOURCE_URLS = [LX_PIN_URL]
const MIN_SCRIPT_SIZE = 1024
const MAX_SCRIPT_SIZE = 300 * 1024
// 源脚本自带多线路并发与总超时（totalTimeoutMs），Worker 侧适当放大后仍需外层兜底
const RESOLVE_TIMEOUT_MS = 15000

// isolate 内缓存：避免每个请求都查 D1 / 重新初始化源脚本
let cachedSource = null // { script, version, name, fetchedAt }
let cachedRuntime = null // { key, resolve, inited }

// lx 运行时垫片：实现源脚本实际用到的最小 API 面（request/on/send/EVENT_NAMES/version）。
// request 回调协议与 lx-music 一致：callback(error, { statusCode, headers, body }, body)，
// 返回取消函数（源脚本用它中断超时的请求）。
function createLxShim() {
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
    env: { // 源脚本可通过 lx.env 读取宿主声明的用户参数；这里仅暴露非敏感的默认项
      version: '2.0.0'
    },
    on(event, handler) {
      handlers[event] = handler
    },
    send(event, data) {
      sent.push({ event, data })
    },
    // lx.request：options 支持 { method, headers, body, timeout }；
    // callback(error, { statusCode, headers, body }, body)；返回取消函数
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
        callback(null, {
          statusCode: res.status,
          headers: Object.fromEntries(res.headers.entries()),
          body: text
        }, text)
      }).catch((e) => {
        clearTimeout(timer)
        callback(e)
      })
      return () => {
        clearTimeout(timer)
        try { controller.abort() } catch (_) {}
      }
    },
    utils: {} // 源脚本未使用 lx.utils；预留空对象避免异常
  }
  return { lx, handlers, sent, EVENT_NAMES }
}

// 在隔离作用域内执行源脚本（IIFE 会立即通过 lx.on 注册处理器），
// 返回解析入口。配置经 globalThis.__QINGLIU_CONFIG__ 注入（源脚本原生支持）。
function initRuntime(script, version) {
  const { lx, handlers, sent } = createLxShim()
  // Worker 内解析超时比 lx 客户端放宽（上游接口往返更长），但保留外层兜底
  globalThis.lx = lx
  globalThis.__QINGLIU_CONFIG__ = {
    requestTimeoutMs: 6000,
    headTimeoutMs: 4000,
    totalTimeoutMs: 10000,
    maxHttpRequests: 6,
    maxResolverJobs: 3
  }
  try {
    new Function(script)()
  } finally {
    delete globalThis.lx
    delete globalThis.__QINGLIU_CONFIG__
  }
  const requestHandler = handlers[lx.EVENT_NAMES.request]
  if (typeof requestHandler !== 'function') throw new Error('音源脚本未注册请求处理器')
  const runtime = {
    version,
    resolve(source, musicInfo, quality) {
      return requestHandler({ action: 'musicUrl', source, info: { musicInfo, type: quality } })
    },
    inited: sent.find(s => s.event === lx.EVENT_NAMES.inited)?.data || null
  }
  return runtime
}

// 校验脚本是否为固定版（哈希一致 + 特征标记 + 大小限制），返回元信息或 null。
// 哈希是硬门槛：上游或传输途中任何改动都会让校验失败，脚本不会入库也不会执行。
async function validateScript(script) {
  if (typeof script !== 'string' || script.length < MIN_SCRIPT_SIZE || script.length > MAX_SCRIPT_SIZE) return null
  if (!await isPinnedLxScript(script)) return null
  if (!script.includes('globalThis.lx') || !script.includes('EVENT_NAMES') || !script.includes('musicUrl')) return null
  const name = (script.match(/@name\s+([^\r\n*]+)/) || [])[1]?.trim() || SOURCE_NAME
  const version = (script.match(/@version\s+([^\r\n*]+)/) || [])[1]?.trim() || ''
  return { script, name, version }
}

// 确保表存在（幂等；与 schema.sql 中的建表语句一致）
async function ensureTable(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS lx_source (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      name       TEXT NOT NULL,
      version    TEXT NOT NULL,
      script     TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      status     TEXT NOT NULL
    )
  `).run()
}

// 从 D1 读取当前源脚本（带 isolate 缓存）
async function getLxSource(db) {
  if (cachedSource && Date.now() - cachedSource.cachedAt < 60000) return cachedSource
  await ensureTable(db)
  const row = await db.prepare('SELECT name, version, script, fetched_at, status FROM lx_source WHERE id = 1').first()
  cachedSource = row
    ? { name: row.name, version: row.version, script: row.script, fetchedAt: row.fetched_at, status: row.status, cachedAt: Date.now() }
    : null
  return cachedSource
}

// 拉取并入库源脚本；失败时保留旧版本（不做破坏性覆盖），返回执行摘要
async function updateLxSource(db) {
  const result = { ok: false, version: '', source: SOURCE_URLS[0], message: '' }
  for (const url of SOURCE_URLS) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'hutao-music-worker/1.0 (+lx-music-source updater)' },
        signal: AbortSignal.timeout(20000)
      })
      if (!res.ok) {
        result.message = `HTTP ${res.status}`
        continue
      }
      const script = await res.text()
      const valid = await validateScript(script)
      if (!valid) {
        result.message = '脚本校验未通过（与固定版哈希不一致或特征标记不符）'
        continue
      }
      await ensureTable(db)
      await db.prepare(`
        INSERT INTO lx_source (id, name, version, script, fetched_at, status)
        VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          name = excluded.name, version = excluded.version,
          script = excluded.script, fetched_at = excluded.fetched_at, status = excluded.status
      `).bind(valid.name, valid.version, valid.script, Date.now(), '可用').run()
      cachedSource = null // 使 isolate 缓存失效，下个请求用新脚本重建运行时
      result.ok = true
      result.version = valid.version
      result.message = '已更新'
      break
    } catch (e) {
      result.message = e.message
    }
  }
  if (!result.ok) {
    const current = await getLxSource(db).catch(() => null)
    result.message += current ? '（保留当前可用版本）' : '（当前无可用音源脚本）'
  }
  return result
}

// 平台名 → lx 音源的 source 键（qingliang 支持 tx/wy/kg/kw 四平台）
const PLATFORM_TO_LX = {
  'QQ音乐': 'tx',
  '网易云音乐': 'wy',
  '酷狗音乐': 'kg',
  '酷我音乐': 'kw'
}

// 音质档位 → lx 音质的 type 值
const QUALITY_TO_LX = { standard: '128k', high: '320k', lossless: 'flac' }

/**
 * 通过 lx 动态音源解析播放地址。仅支持 QQ/网易/酷狗/酷我四平台。
 * @param {object} env Worker 绑定（DB）
 * @param {object} p 参数：{ platform(平台名), id, mid, mediaMid, copyrightId, contentId,
 *                     quality('standard'|'high'|'lossless') }
 * @returns {Promise<string|null>} 直链 URL；音源未配置/不支持平台/解析失败返回 null
 */
export async function resolveViaLxSource(env, p) {
  const platformKey = PLATFORM_TO_LX[p.platform]
  if (!platformKey) return null
  const source = await getLxSource(env.DB).catch(() => null)
  if (!source || source.status !== '可用') return null
  // 执行前再验一次哈希：D1 中可能是固定版本上线前自动更新的旧脚本，
  // 或被其他途径改写过；不匹配就不用音源，回退官方/第三方解析链
  if (!await isPinnedLxScript(source.script)) return null

  // isolate 缓存的运行时与当前脚本版本不一致（定时任务刚更新过）时重建
  if (!cachedRuntime || cachedRuntime.key !== source.version + ':' + source.fetchedAt) {
    cachedRuntime = {
      key: source.version + ':' + source.fetchedAt,
      runtime: initRuntime(source.script, source.version)
    }
  }

  // musicInfo 字段对齐 lx 音源的读取习惯：各平台按 getId 的字段优先级取 ID，
  // name/singer/album/interval 供同曲换源匹配使用
  const musicInfo = {
    songmid: p.mid || p.id,
    mid: p.mid || p.id,
    id: p.id,
    hash: platformKey === 'kg' ? p.id : (p.hash || ''),
    rid: platformKey === 'kw' ? String(p.id || '').replace(/^MUSIC_/, '') : (p.rid || ''),
    copyrightId: p.copyrightId || '',
    albumId: p.albumId || '',
    name: p.name || '',
    songname: p.name || '',
    songName: p.name || '',
    singer: p.singer || '',
    artist: p.singer || '',
    album: p.album || '',
    albumName: p.album || '',
    interval: p.intervalMs ? Math.round(p.intervalMs / 1000) : (p.intervalSec || 0)
  }

  const quality = QUALITY_TO_LX[p.quality] || '128k'
  const resolve = Promise.race([
    Promise.resolve(cachedRuntime.runtime.resolve(platformKey, musicInfo, quality)),
    new Promise((_, reject) => setTimeout(() => reject(new Error('lx 音源解析超时')), RESOLVE_TIMEOUT_MS))
  ])
  const url = await resolve
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  // 音源解析失败时会回落固定占位音频，校验不通过返回 null，
  // 让前端提示「无法获取」而不是播放与歌曲无关的声音
  const durationSec = p.intervalMs ? Math.round(p.intervalMs / 1000) : (p.intervalSec || 0)
  if (!await isRealAudioUrl(url, durationSec)) return null
  return url
}

// 当前音源状态（供 /api/lx-source 观测端点使用）
export async function getLxSourceStatus(db) {
  const source = await getLxSource(db).catch(() => null)
  if (!source) return { configured: false, name: SOURCE_NAME, label: SOURCE_LABEL, urls: SOURCE_URLS, pinnedVersion: LX_PIN_VERSION, pinnedSha256: LX_PIN_SHA256 }
  return {
    configured: true,
    name: source.name,
    version: source.version,
    fetchedAt: source.fetchedAt,
    fetchedAtText: new Date(source.fetchedAt).toISOString(),
    status: source.status,
    scriptSize: source.script.length,
    label: SOURCE_LABEL,
    urls: SOURCE_URLS,
    pinnedVersion: LX_PIN_VERSION,
    pinnedSha256: LX_PIN_SHA256,
    // 入库脚本是否为当前固定版；false 时不会被执行，需手动触发更新刷新
    isPinned: await isPinnedLxScript(source.script)
  }
}

// 读取当前入库的源脚本原始记录（供 /api/lx-source/script 镜像端点下发 App）
export async function getLxSourceScript(db) {
  const source = await getLxSource(db).catch(() => null)
  if (!source) return null
  return { name: source.name, version: source.version, script: source.script, fetchedAt: source.fetchedAt }
}

export { SOURCE_NAME, SOURCE_URLS, updateLxSource }

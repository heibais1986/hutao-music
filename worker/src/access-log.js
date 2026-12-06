// Workers 版访问日志：与 Node 版 server/access-log.js 行为对等，存储层不同：
// - Node 版：内存 Map 聚合 + setInterval 定期把全量数据覆盖写 server/log/access.json
// - Workers 版：isolate 全局内存聚合 + 惰性检查每 30s 把「增量」写入 D1
// 为什么是增量而不是全量覆盖：Workers 同时存在多个 isolate 且随时被回收，
// 各 isolate 只知道自己窗口内的访问；数据库端用 ON CONFLICT 累加合并，
// 天然支持多 isolate 并发写且互不覆盖。设备/网络等画像字段取最近非空值。
// 说明：isolate 回收会丢失最多 30s 未落库的增量，对站长概览场景可接受。

// 聚合结果每隔多少毫秒落库一次（与 Node 版 FLUSH_INTERVAL 一致）
const FLUSH_INTERVAL = 30000
// 在线 IP 归属地接口超时（毫秒）
const GEO_TIMEOUT = 4000
// 单次落库的最大 SQL 条数保护：D1 batch 有条数/大小上限，超出部分留到下轮
const MAX_BATCH = 200

// 聚合表：ip -> { requests, flushedRequests, firstSeen, lastSeen, geo, isp, network,
//                device, os, browser, paths, flushedPaths }
// 模块级常量在 isolate 存活期间跨请求共享，等价于 Node 版的模块级 Map
const stats = new Map()
// 待解析归属地的 IP 集合：首次见到的外网 IPv4 会入队，异步解析完成后写回 stats
const pendingGeo = new Set()
// 上次落库时间戳：0 表示该 isolate 还没落过库
let lastFlushAt = 0

// 解析 User-Agent，返回 { device, os, browser, network }（逻辑与 Node 版一致）
function parseUA(ua = '') {
  const u = ua.toLowerCase()
  let device = '桌面端'
  let os = '未知系统'
  let browser = '未知浏览器'
  // 设备类型：优先按常见关键字判断
  if (/ipad|tablet/.test(u)) device = '平板'
  else if (/iphone|android|mobile/.test(u)) device = '移动端'
  // 操作系统
  if (u.includes('windows')) os = 'Windows'
  else if (u.includes('android')) os = 'Android'
  else if (u.includes('iphone') || u.includes('ipad')) os = 'iOS'
  else if (u.includes('mac os')) os = 'macOS'
  else if (u.includes('linux')) os = 'Linux'
  // 浏览器/App
  if (u.includes('micromessenger')) browser = '微信内置'
  else if (u.includes('capacitor')) browser = 'Capacitor(APK)'
  else if (u.includes('edg/') || u.includes('edge/')) browser = 'Edge'
  else if (u.includes('opera') || u.includes('opr/')) browser = 'Opera'
  else if (u.includes('qqbrowser')) browser = 'QQ浏览器'
  else if (u.includes('ucbrowser')) browser = 'UC浏览器'
  else if (u.includes('chrome')) browser = 'Chrome'
  else if (u.includes('firefox')) browser = 'Firefox'
  else if (u.includes('safari')) browser = 'Safari'
  // 网络状态：优先从 UA 特征推断 WebView/微信场景
  let network = '未知网络'
  if (u.includes('wv') || u.includes('webview') || u.includes('capacitor')) {
    network = 'App内WebView'
    if (u.includes('android')) network = 'Android WebView'
    if (u.includes('iphone') || u.includes('ipad')) network = 'iOS WebView'
  } else if (u.includes('micromessenger')) {
    network = '微信内置浏览器'
  }
  if (network === '未知网络') network = device === '移动端' ? '移动网络/无线' : '有线/无线'
  return { device, os, browser, network }
}

// 内网/本机地址的可见标注，替代空 geo（与 Node 版一致）
function localGeoLabel(ip) {
  if (!ip || ip === 'unknown') return '未知'
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return '本机(127.0.0.1)'
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return '内网'
  if (ip.startsWith('172.')) return '内网'
  if (ip.includes(':')) return '本机(IPv6)'
  return ''
}

// 判定是否为外部 IPv4（可在线解析归属地）：内网/本机/IPv6 均返回 false
function isExternalIPv4(ip) {
  if (!ip || ip === 'unknown' || ip.includes(':')) return false
  if (ip === '127.0.0.1' || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('172.')) return false
  return true
}

// 在线解析 IP 归属地：优先 ipinfo.io（含运营商 ASN），失败回退 ip-api.com 中文接口。
// 与 Node 版差异：真实客户端 IP 由 Cloudflare 的 CF-Connecting-IP 头直接给出，更可靠
async function resolveGeo(ip, s) {
  // 接口一：ipinfo.io（精度高，包含 ASN/运营商信息）
  try {
    const res = await fetch(`https://ipinfo.io/${ip}/json`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(GEO_TIMEOUT)
    })
    const json = await res.json()
    if (json?.city) {
      // 拼接为 "国家 省份 城市" 格式
      s.geo = [json.country, json.region, json.city].filter(Boolean).join(' ')
      // 从 org 字段提取运营商（格式：ASxxxx 运营商名）
      s.isp = (json.org || '').replace(/^AS\d+\s+/, '') || ''
      return
    }
  } catch { /* 该接口失败则继续尝试下一个 */ }
  // 接口二：ip-api.com（UTF-8，国际可访问，兜底）
  try {
    const res = await fetch(`http://ip-api.com/json/${ip}?lang=zh-CN&fields=status,country,regionName,city,isp`, {
      signal: AbortSignal.timeout(GEO_TIMEOUT)
    })
    const json = await res.json()
    if (json?.status === 'success') {
      s.geo = [json.country, json.regionName, json.city].filter(Boolean).join(' ')
      s.isp = json.isp || ''
    }
  } catch { /* 全部失败则保留 unknown */ }
}

// 记录一次访问：c 为 Hono 上下文。只做内存聚合（同步、廉价），落库交给 waitUntil
function record(c) {
  // 跳过健康检查与静态资源请求（与 Node 版同一套过滤规则）
  // 注意：Hono 里 c.req.path 是 getter 属性不是方法
  if (/\.(js|css|png|jpe?g|gif|svg|ico|woff2?|ttf|eot|map)(\?|$)/i.test(c.req.path)) return
  // Cloudflare 边缘直接提供真实客户端 IP，无需自己解析 x-forwarded-for 链
  const ip = c.req.header('CF-Connecting-IP')
    || (c.req.header('x-forwarded-for') || '').split(',')[0].trim()
    || 'unknown'
  const ua = c.req.header('user-agent') || ''
  // 前端 api.js 通过 X-Network-Type 上报真实网络类型（wifi/4g/3g/2g），有则覆盖 UA 猜测
  const reportedNetwork = (c.req.header('x-network-type') || '').trim()
  const now = new Date().toISOString()
  const { device, os, browser, network: guessedNetwork } = parseUA(ua)
  const network = reportedNetwork || guessedNetwork

  let s = stats.get(ip)
  if (!s) {
    // 该 isolate 首次见到此 IP：flushed 从 0 起（增量模型不读历史值，由数据库端累加）
    s = {
      requests: 1,
      flushedRequests: 0,
      firstSeen: now,
      lastSeen: now,
      geo: localGeoLabel(ip),
      isp: '',
      network: network || '',
      device: device || '',
      os: os || '',
      browser: browser || '',
      paths: {},
      flushedPaths: {}
    }
    stats.set(ip, s)
    // 外网 IPv4 入队待解析归属地（内网地址跳过在线解析）
    if (isExternalIPv4(ip)) pendingGeo.add(ip)
  } else {
    s.requests++
    s.lastSeen = now
    // 后续访问用最新上报的网络类型覆盖（网络环境可能切换）
    if (network) s.network = network
  }
  // 累计路径访问次数（不记录查询参数，避免入库搜索关键词等敏感信息）
  const key = `${c.req.method} ${c.req.path}`
  s.paths[key] = (s.paths[key] || 0) + 1
}

// 处理归属地解析队列：并发解析所有待处理 IP（每个自带 4s 超时，不会拖垮整体）
async function resolveAllPendingGeo() {
  if (!pendingGeo.size) return
  const jobs = [...pendingGeo].map(async (ip) => {
    const s = stats.get(ip)
    pendingGeo.delete(ip)
    if (!s) return
    await resolveGeo(ip, s)
  })
  await Promise.all(jobs)
}

// 把内存里的增量数据写入 D1：
// - stats 表累加 requests、更新画像字段
// - paths 表按 (ip, path_key) 粒度累加计数
// 成功后把 flushed 基线推进到当前值，下轮只上报新增量（避免重复累加）
export async function flush(env) {
  // 这里原有一句 debugCounter.flushCalls++，但 debugCounter 从未定义，每次落库都会抛
  // ReferenceError 并被中间件吞掉，导致线上 access_stats 始终是空表（访客统计一直没记上）。
  // 属于遗留的调试残留，直接删除；落库本身不需要计数。
  if (!env.DB) return 0
  if (Date.now() - lastFlushAt < FLUSH_INTERVAL) return 0
  // 先推进时间戳再执行写入：即使本次失败也只是丢一轮，避免高并发下重复触发
  lastFlushAt = Date.now()

  const batch = []
  // 本轮完整落库的 IP 及其快照：以「IP 整组」为单位入队，容量不够就整体留到下轮，
  // 保证不会出现同一 IP 一半增量入库、基线却被推进的丢数据情况
  const completed = []
  const now = new Date().toISOString()

  for (const [ip, s] of stats) {
    const deltaRequests = s.requests - s.flushedRequests
    // 路径维度也只挑出有增量的键
    const pathDeltas = Object.entries(s.paths)
      .filter(([key, count]) => count - (s.flushedPaths[key] || 0) > 0)
    if (deltaRequests <= 0 && !pathDeltas.length) continue

    const group = []
    if (deltaRequests > 0) {
      // CASE 写法保证已有画像不为空时不被空字符串覆盖
      group.push(env.DB.prepare(
        `INSERT INTO access_stats (ip, requests, first_seen, last_seen, geo, isp, network, device, os, browser, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(ip) DO UPDATE SET
           requests = requests + excluded.requests,
           last_seen = excluded.last_seen,
           geo = CASE WHEN excluded.geo != '' THEN excluded.geo ELSE access_stats.geo END,
           isp = CASE WHEN excluded.isp != '' THEN excluded.isp ELSE access_stats.isp END,
           network = CASE WHEN excluded.network != '' THEN excluded.network ELSE access_stats.network END,
           device = CASE WHEN excluded.device != '' THEN excluded.device ELSE access_stats.device END,
           os = CASE WHEN excluded.os != '' THEN excluded.os ELSE access_stats.os END,
           browser = CASE WHEN excluded.browser != '' THEN excluded.browser ELSE access_stats.browser END,
           updated_at = excluded.updated_at`
      ).bind(
        ip, deltaRequests, s.firstSeen, now,
        s.geo || '', s.isp || '', s.network || '',
        s.device || '', s.os || '', s.browser || '',
        now
      ))
    }
    for (const [key, count] of pathDeltas) {
      group.push(env.DB.prepare(
        `INSERT INTO access_paths (ip, path_key, count) VALUES (?1, ?2, ?3)
         ON CONFLICT(ip, path_key) DO UPDATE SET count = count + excluded.count`
      ).bind(ip, key, count - (s.flushedPaths[key] || 0)))
    }

    // 单轮 batch 条数保护：放不下就结束本轮（该 IP 基线未动，下轮继续）
    if (batch.length + group.length > MAX_BATCH) break
    batch.push(...group)
    completed.push({ ip, snapshotRequests: s.requests, snapshotPaths: { ...s.paths } })
  }
  if (!batch.length) return 0

  await env.DB.batch(batch)

  // 写入成功后推进基线到本轮快照值
  for (const item of completed) {
    const s = stats.get(item.ip)
    if (!s) continue
    s.flushedRequests = item.snapshotRequests
    s.flushedPaths = item.snapshotPaths
  }
  return batch.length
}

// Hono 中间件工厂：先放行请求拿到最终路径，再同步记录内存计数；
// 归属地解析与 D1 落库都放进 waitUntil，不阻塞响应返回
export default function accessLogger() {
  return async (c, next) => {
    await next()
    try {
      record(c)
    } catch { /* 统计失败不影响主流程 */ }
    try {
      // 落库失败要留痕：静默吞掉会让站长以为没访客，排查无从下手
      c.executionCtx.waitUntil(
        resolveAllPendingGeo().then(() => flush(c.env)).catch((e) => {
          console.error('访问日志落库失败:', e.message)
        })
      )
    } catch { /* 无 executionCtx 的环境（如测试）忽略 */ }
  }
}

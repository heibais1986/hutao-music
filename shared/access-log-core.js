// 访问日志脱敏的同构核心：Node 与 Worker 共用同一套规则。
//
// 原则：站长概览只需要「大概多少访客、用什么设备、访问了哪些接口」，
// 不需要能定位到个人的完整 IP 与精确归属地。因此：
// - IP 入库前打码：IPv4 保留前三段（/24 网段），IPv6 保留前三组；
// - 不再把访客 IP 发给 ipinfo / ip-api 等第三方归属地接口
//   （Worker 版改用 Cloudflare request.cf 自带的粗粒度地区，Node 版不解析）；
// - 路径中的动态标识（音频 key、下载文件名等）归一化后再计数，
//   避免把副本 key 这类能力标识写进日志；
// - 记录保留 90 天，过期自动清理（两端落库时执行）。

// 访问记录保留天数
export const ACCESS_LOG_RETENTION_DAYS = 90

/**
 * IP 打码。参数：ip - 原始 IP 字符串；返回打码后的聚合键。
 * IPv4：1.2.3.4 -> 1.2.3.0；IPv6：保留前三组，其余补 ::；
 * 本机/内网/未知原样返回（它们本身不指向个人）。
 */
export function maskIp(ip) {
  const raw = String(ip || '').trim().replace(/^::ffff:/i, '')
  if (!raw || raw === 'unknown' || raw === 'localhost') return raw || 'unknown'
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw)) {
    const parts = raw.split('.')
    if (parts[0] === '127' || parts[0] === '10' || (parts[0] === '192' && parts[1] === '168')) return raw
    return `${parts[0]}.${parts[1]}.${parts[2]}.0`
  }
  if (raw.includes(':')) {
    if (raw === '::1') return raw
    const groups = raw.split(':').filter(Boolean)
    return groups.slice(0, 3).join(':') + '::'
  }
  return 'unknown'
}

/**
 * 路径归一化：把动态段替换为占位符再计数。
 * 参数：path - 请求路径（不含查询参数）；返回归一化路径。
 * 覆盖 /api/audio/<key>、/api/download/<文件名> 以及任意长 hex 段。
 */
export function sanitizeLogPath(path) {
  return String(path || '')
    .replace(/\/api\/audio\/[0-9a-f]{16,}/gi, '/api/audio/:key')
    .replace(/\/api\/download\/[^/]+/gi, '/api/download/:file')
    .replace(/\/[0-9a-f]{24,}(?=\/|$)/gi, '/:id')
}

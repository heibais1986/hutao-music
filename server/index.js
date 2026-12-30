import express from 'express'
import cors from 'cors'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { existsSync, readFileSync } from 'fs'
import { Readable } from 'stream'
import chartsRouter from './routes/charts.js'
import searchRouter from './routes/search.js'
import songRouter from './routes/song.js'
import accountRouter from './routes/account.js'
import audioRouter from './routes/audio.js'
import recognizeRouter from './routes/recognize.js'
import similarRouter from './routes/similar.js'
import accessLogger from './access-log.js'
// 代理收紧：域名白名单 + SSRF 校验 + 超时/体积/类型限制（与 Worker 版共用）
import { fetchProxyTarget, allowedProxyContentType, parseExtraHosts, PROXY_IMAGE_MAX_BYTES, PROXY_AUDIO_MAX_BYTES } from '../shared/proxy-core.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = process.env.PORT || 3001

app.use(cors())
app.use(express.json({ limit: '10mb' }))

// 健康检查本身不需要计入访问日志
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() })
})

// 访问日志：全局记录访问者的 IP/归属地/访问次数/网络状态/设备信息（内部会跳过静态资源与健康检查）
app.use(accessLogger)

app.use('/api/charts', chartsRouter)
app.use('/api/search', searchRouter)
app.use('/api/song', songRouter)
// 账号与云端收藏：/api/auth/* 与 /api/favorites（未匹配的路径由 router 放行给后续中间件）
app.use('/api', accountRouter)
// 收藏歌曲云端音频副本：/api/audio/cache|status|:key
app.use('/api', audioRouter)
// 听歌识曲：/api/recognize（Workers AI 的 Whisper 转歌词后搜索）
app.use('/api', recognizeRouter)
// 单曲电台：/api/similar（以一首歌为种子返回相似歌曲，网页版与 App 共用）
app.use('/api/similar', similarRouter)

// 防盗链代理已收紧（见 shared/proxy-core.js）：只允许已知平台 CDN 域名，
// 复用 SSRF 校验、重定向逐跳复检、响应头超时与体积上限，Content-Type
// 只放行图片/音频。旧实现是任意 URL 的开放代理，可探内网、借本站域名
// 托管任意内容。临时放行新域名：环境变量 PROXY_EXTRA_HOSTS（逗号分隔后缀）
const PROXY_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Referer': 'https://www.bilibili.com/'
}

app.get('/api/proxy/image', async (req, res) => {
  const { url } = req.query
  if (!url) return res.status(400).json({ code: 400, message: 'url required' })
  try {
    const upstream = await fetchProxyTarget(decodeURIComponent(url), {
      headers: PROXY_HEADERS,
      extraHosts: parseExtraHosts(process.env.PROXY_EXTRA_HOSTS),
      maxBytes: PROXY_IMAGE_MAX_BYTES
    })
    const contentType = allowedProxyContentType('image', upstream.headers.get('content-type'))
    if (!contentType) return res.status(502).json({ code: 502, message: 'upstream is not an image' })
    res.setHeader('Content-Type', contentType)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'public, max-age=86400')
    // 禁止浏览器把响应嗅探成 HTML 等其他类型在本域执行
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const stream = Readable.fromWeb(upstream.body)
    // 客户端断开时销毁上游流，避免连接与带宽被已无人接收的响应占住
    req.on('close', () => stream.destroy())
    stream.on('error', () => { try { res.destroy() } catch { /* 客户端已断开 */ } })
    stream.pipe(res)
  } catch (e) {
    res.status(e.status || 502).json({ code: e.status || 502, message: e.message })
  }
})

app.get('/api/proxy/audio', async (req, res) => {
  const { url } = req.query
  if (!url) return res.status(400).json({ code: 400, message: 'url required' })
  try {
    const fetchHeaders = { ...PROXY_HEADERS }
    if (req.headers.range) fetchHeaders['Range'] = req.headers.range
    const upstream = await fetchProxyTarget(decodeURIComponent(url), {
      headers: fetchHeaders,
      extraHosts: parseExtraHosts(process.env.PROXY_EXTRA_HOSTS),
      maxBytes: PROXY_AUDIO_MAX_BYTES
    })
    const contentType = allowedProxyContentType('audio', upstream.headers.get('content-type') || 'audio/mpeg')
    if (!contentType) return res.status(502).json({ code: 502, message: 'upstream is not audio' })
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', contentType)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (upstream.headers.get('content-length')) res.setHeader('Content-Length', upstream.headers.get('content-length'))
    if (upstream.headers.get('content-range')) res.setHeader('Content-Range', upstream.headers.get('content-range'))
    // 以上游实际状态为准：带 Range 但上游回 200 全量时不能谎报 206，
    // 否则播放器会按字节段解析整首歌导致进度错乱（旧实现无条件回 206）
    res.status(upstream.status)
    const stream = Readable.fromWeb(upstream.body)
    req.on('close', () => stream.destroy())
    stream.on('error', () => { try { res.destroy() } catch { /* 客户端已断开 */ } })
    stream.pipe(res)
  } catch (e) {
    res.status(e.status || 502).json({ code: e.status || 502, message: e.message })
  }
})

// APK 版本检查：读 server/downloads/version.json，返回最新版本与安装包下载地址
// 支持两种下载方式：
//   1. 带版本号：/downloads/胡桃音悦-1.0.4.apk（精确版本）
//   2. 固定URL：/downloads/胡桃音悦.apk（自动重定向到最新版，绕浏览器缓存）
app.get('/api/version', (req, res) => {
  try {
    const data = JSON.parse(readFileSync(versionJsonPath, 'utf8').replace(/^\uFEFF/, ''))
    if (!data || !data.version || !data.apkFile) {
      return res.status(404).json({ code: 404, message: 'no release' })
    }
    // 带版本号的精确下载地址
    const versionedUrl = `/downloads/${encodeURIComponent(data.apkFile)}`
    // 固定URL：始终指向最新版文件名（带 ?v= 版本号绕浏览器缓存）
    const fixedUrl = `/downloads/${encodeURIComponent(data.apkFileFixed || '胡桃音悦.apk')}?v=${data.version}`
    res.json({
      code: 200,
      data: {
        version: String(data.version),
        apkUrl: versionedUrl,
        apkUrlFixed: fixedUrl,
        notes: data.notes || ''
      }
    })
  } catch {
    res.status(404).json({ code: 404, message: 'no release' })
  }
})

// 静态托管安装包目录（/downloads/胡桃音悦.apk），强制下载行为
const downloadsDir = resolve(__dirname, 'downloads')
const versionJsonPath = resolve(downloadsDir, 'version.json')
if (existsSync(downloadsDir)) {
  // 固定URL：/downloads/胡桃音悦.apk 重定向到最新版文件（绕浏览器缓存）
  app.get('/downloads/%E8%83%A1%E6%A1%83%E9%9F%B3%E6%82%A6.apk', (req, res) => {
    try {
      const data = JSON.parse(readFileSync(versionJsonPath, 'utf8').replace(/^\uFEFF/, ''))
      if (data?.apkFile) {
        return res.redirect(302, `/downloads/${encodeURIComponent(data.apkFile)}`)
      }
    } catch {}
    // fallback：version.json 不可读时退回最新已知的版本文件
    res.redirect(302, '/downloads/%E8%83%A1%E6%A1%83%E9%9F%B3%E6%82%A6-1.2.5.apk')
  })
  app.use('/downloads', express.static(downloadsDir, {
    setHeaders: (res) => res.setHeader('Content-Disposition', 'attachment')
  }))
}

const distDir = resolve(__dirname, '../dist')
if (existsSync(distDir)) {
  app.use(express.static(distDir))
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(resolve(distDir, 'index.html'))
    }
  })
}

app.listen(PORT, () => {
  console.log(`胡桃音悦 API Server running on http://localhost:${PORT}`)
})

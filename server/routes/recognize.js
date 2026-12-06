// Express 端「听歌识曲」接口。
// 路由契约、限流规则与 worker/src/recognize.js 完全一致，前端一套代码对接两个后端。
//
// 流程：前端录 15 秒 16k 单声道 WAV 上传 → Whisper 转成文字（听到的歌词）
// → 过滤幻觉 → 网易云歌词搜索 + 歌名搜索 → 候选按名次计分返回，前端多段投票后给出结果。
//
// 与 Worker 版的差别只在转写这一步：Node 没有 Workers AI 绑定，改走 Workers AI 的 REST 接口，
// 需要配置环境变量 CLOUDFLARE_ACCOUNT_ID 与 CLOUDFLARE_API_TOKEN（令牌要有 Workers AI 运行权限），
// 可用 `node --env-file=.env server/index.js` 启动。未配置时接口返回 503，不影响其它功能。
//
// 为什么要限流：每次调用都消耗 Workers AI 的 neurons（免费 10,000/天）。接口不要求登录，
// 必须有每日总量上限与单 IP 频率限制，否则额度被刷光后所有人都用不了，
// 账号若开通了按量计费还会直接产生费用。
import express, { Router } from 'express'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import {
  WHISPER_MODEL, DEFAULT_DAILY_LIMIT, MAX_RECOGNIZE_BYTES, inspectWav, matchCandidates
} from '../../shared/recognize-core.js'
import * as netease from '../services/netease.js'

const router = Router()

const ok = (res, data) => res.json({ code: 200, data })
const fail = (res, status, message) => res.status(status).json({ code: status, message })

// 单 IP 频率限制。Node 是单进程，计数在进程内共享，重启后清零
const IP_LIMIT_PER_MINUTE = 10
const IP_LIMIT_PER_HOUR = 60
const ipHits = new Map()

// 该 IP 是否超过频率限制；未超过时顺带记下这一次
function overIpLimit(ip) {
  const now = Date.now()
  let entry = ipHits.get(ip)
  if (!entry || now - entry.start > 3_600_000) {
    // 条目过多时整体清理：只保留最近一小时内活跃过的 IP，防止内存无限增长
    if (ipHits.size > 5000) {
      for (const [k, v] of ipHits) if (now - v.start > 3_600_000) ipHits.delete(k)
    }
    entry = { start: now, times: [] }
    ipHits.set(ip, entry)
  }
  entry.times = entry.times.filter(t => now - t < 3_600_000)
  const lastMinute = entry.times.filter(t => now - t < 60_000).length
  if (entry.times.length >= IP_LIMIT_PER_HOUR || lastMinute >= IP_LIMIT_PER_MINUTE) return true
  entry.times.push(now)
  return false
}

// 每日次数持久化到 server/data/recognize-usage.json（该目录已在 .gitignore），
// 进程重启后计数不丢。读写都是同步操作，单进程内不存在并发覆盖
const DATA_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'recognize-usage.json')

// 当日识别次数 +1 并返回累计值。按 UTC 日期计数，与 Workers AI 每日额度的重置时刻一致
function bumpDailyCount(day) {
  let usage = {}
  try {
    // 去掉可能存在的 UTF-8 BOM
    const raw = JSON.parse(readFileSync(DATA_FILE, 'utf8').replace(/^\uFEFF/, ''))
    if (raw && typeof raw === 'object') usage = raw
  } catch { /* 文件不存在或损坏时从 0 开始计 */ }
  const count = (Number(usage[day]) || 0) + 1
  // 只保留最近 3 天的记录，文件不会越积越大
  const keepFrom = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
  const next = { [day]: count }
  for (const k of Object.keys(usage)) if (k >= keepFrom && k !== day) next[k] = usage[k]
  mkdirSync(dirname(DATA_FILE), { recursive: true })
  const tmp = `${DATA_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(next))
  renameSync(tmp, DATA_FILE)
  return count
}

// 调 Workers AI 的 Whisper 转写。不传 language 让模型自动识别语种（中英文歌都要能认）；
// 不能开 vad_filter：实测它会把歌声当「非语音」裁掉，只剩零点几秒后被乱认成别的语言
async function transcribe(bytes) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !token) {
    throw Object.assign(new Error('识曲服务未配置（缺少 CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN）'), { notConfigured: true })
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${WHISPER_MODEL}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    // REST 接口用 JSON 传 base64 音频（Worker 版走绑定，直接传二进制）
    body: JSON.stringify({ audio: Buffer.from(bytes).toString('base64') }),
    signal: AbortSignal.timeout(60_000)
  })
  const json = await res.json().catch(() => null)
  if (!json?.success) throw new Error(json?.errors?.[0]?.message || `HTTP ${res.status}`)
  return String(json.result?.text ?? '')
}

// 请求体是二进制 WAV，不是 JSON：全局的 express.json 不会解析它，这里按原始字节接收并限制体积
router.post('/recognize', express.raw({ type: () => true, limit: MAX_RECOGNIZE_BYTES + 1024 }), async (req, res) => {
  // 未配置时在读取请求体之前就拒绝，也不占用每日次数
  if (!process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_API_TOKEN) {
    return fail(res, 503, '识曲服务未配置（缺少 CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN）')
  }
  if (overIpLimit(req.ip || '')) return fail(res, 429, '识别太频繁，请稍后再试')

  const wav = inspectWav(req.body)
  if (!wav.ok) return fail(res, 400, wav.error)

  const limit = Number(process.env.RECOGNIZE_DAILY_LIMIT) || DEFAULT_DAILY_LIMIT
  let used
  try {
    used = bumpDailyCount(new Date().toISOString().slice(0, 10))
  } catch (e) {
    // 计数失败时拒绝服务：宁可暂时不可用，也不能在没有上限的情况下继续消耗额度
    return fail(res, 503, `识曲服务暂时不可用：${e?.message || e || '磁盘异常'}`)
  }
  if (used > limit) return fail(res, 429, '今日识曲次数已用完，明天再试')

  let text
  try {
    text = await transcribe(req.body)
  } catch (e) {
    return fail(res, 503, `语音识别失败：${e?.message || e || '服务异常'}`)
  }

  const result = await matchCandidates(text, {
    searchLyrics: netease.searchSongsByLyrics,
    searchSongs: netease.searchSongs
  })
  return ok(res, { ...result, durationSec: Math.round(wav.durationSec * 10) / 10 })
})

export default router

// Cloudflare Workers 端「听歌识曲」接口：POST /api/recognize
// 与 server/routes/recognize.js 使用完全相同的接口契约和 shared/recognize-core.js 规则，
// 前端一套代码对接两个后端。
//
// 流程：前端录 15 秒 16k 单声道 WAV 上传 → Workers AI 的 Whisper 转成文字（听到的歌词）
// → 过滤幻觉 → 网易云歌词搜索 + 歌名搜索 → 候选按名次计分返回，前端多段投票后给出结果。
// Workers AI 没有音频指纹模型，这是免费额度内能做到的替代方案，只对有人声演唱的片段有效。
//
// 为什么要限流：每次调用都消耗 Workers AI 的 neurons（免费 10,000/天）。接口不要求登录，
// 必须有每日总量上限与单 IP 频率限制，否则额度被刷光后所有人都用不了，
// 账号若开通了按量计费还会直接产生费用。
import {
  WHISPER_MODEL, DEFAULT_DAILY_LIMIT, MAX_RECOGNIZE_BYTES, MAX_RECOGNIZE_SEC,
  inspectWav, matchCandidates
} from '../../shared/recognize-core.js'
import * as netease from '../../server/services/netease.js'

const ok = (c, data) => c.json({ code: 200, data })
const fail = (c, status, message) => c.json({ code: status, message }, status)

// 单 IP 频率限制。计数存在 isolate 内存里，各机房各算各的，只是尽力而为；
// 真正的硬上限是下面 D1 里的每日总量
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

// 当日识别次数 +1 并返回累计值。按 UTC 日期计数，与 Workers AI 每日额度的重置时刻一致。
// 表不存在时自动建表（与 schema.sql 是同一条建表语句）：线上忘记执行 schema
// 也不会让识曲接口失去每日上限
async function bumpDailyCount(db, day) {
  const bump = () => db.prepare(
    'INSERT INTO recognize_usage (day, count) VALUES (?1, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1 RETURNING count'
  ).bind(day).first()
  try {
    return Number((await bump())?.count || 0)
  } catch (e) {
    if (!/no such table/i.test(String(e?.message || ''))) throw e
    try {
      await db.prepare(
        'CREATE TABLE IF NOT EXISTS recognize_usage (day TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0)'
      ).run()
    } catch { /* 并发首请求时另一个 isolate 已经把表建好 */ }
    return Number((await bump())?.count || 0)
  }
}

// 音频转 base64。一次 fromCharCode 传几十万个参数会栈溢出，按 32KB 分块拼接
function toBase64(buf) {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  }
  return btoa(s)
}

// 调 Whisper 转写，返回转写文本。
// 音频必须以 base64 字符串传给 AI 绑定（{ audio: '<base64>' }，与 REST 接口相同）：线上实测直接传
// ArrayBuffer 会报「5006: Type mismatch of '/audio', 'string' not in 'object'」，传 FormData（multipart）
// 与数字数组也都被拒绝，三种里只有 base64 可用。
// 不传 language 让模型自动识别语种（中英文歌都要能认）；不能开 vad_filter：实测它会把歌声当「非语音」
// 裁掉，只剩零点几秒后被乱认成别的语言
async function transcribe(ai, audio) {
  const out = await ai.run(WHISPER_MODEL, { audio: toBase64(audio) })
  // 绑定返回的是 result 本体；兼容 REST 风格的 { result: {... } } 包装
  const r = out && typeof out.text === 'string' ? out : (out?.result || {})
  return String(r?.text ?? '')
}

export function registerRecognizeRoutes(app) {
  app.post('/api/recognize', async (c) => {
    if (!c.env.AI) return fail(c, 503, '识曲服务未配置（缺少 Workers AI 绑定）')
    if (!c.env.DB) return fail(c, 503, '识曲服务未配置（缺少 D1 数据库）')

    const ip = String(c.req.header('cf-connecting-ip') || '')
    if (overIpLimit(ip)) return fail(c, 429, '识别太频繁，请稍后再试')

    // 先看 Content-Length 再读请求体，超长的请求不必整个读进内存
    const declared = Number(c.req.header('content-length') || 0)
    if (declared > MAX_RECOGNIZE_BYTES) return fail(c, 413, `录音过长，单段不能超过 ${MAX_RECOGNIZE_SEC} 秒`)

    // 保持 ArrayBuffer 形态读完请求体，校验时按字节视图解析，转写前再转成 base64
    let audio
    try { audio = await c.req.arrayBuffer() } catch { return fail(c, 400, '请求体读取失败') }
    const wav = inspectWav(audio)
    if (!wav.ok) return fail(c, 400, wav.error)

    const limit = Number(c.env.RECOGNIZE_DAILY_LIMIT) || DEFAULT_DAILY_LIMIT
    let used
    try {
      used = await bumpDailyCount(c.env.DB, new Date().toISOString().slice(0, 10))
    } catch (e) {
      // 计数失败时拒绝服务：宁可暂时不可用，也不能在没有上限的情况下继续消耗额度
      return fail(c, 503, `识曲服务暂时不可用：${e?.message || '数据库异常'}`)
    }
    if (used > limit) return fail(c, 429, '今日识曲次数已用完，明天再试')

    let text
    try {
      text = await transcribe(c.env.AI, audio)
    } catch (e) {
      return fail(c, 503, `语音识别失败：${e?.message || e || '服务异常'}`)
    }

    const result = await matchCandidates(text, {
      searchLyrics: netease.searchSongsByLyrics,
      searchSongs: netease.searchSongs
    })
    return ok(c, { ...result, durationSec: Math.round(wav.durationSec * 10) / 10 })
  })
}

// 听歌识曲的同构核心：Cloudflare Workers / Node 20+ / 浏览器三端共用。
// 只使用纯函数与标准 API，不依赖平台特性，保证两个后端与前端对同一段音频得出同一个结论。
//
// 背景：Cloudflare Workers AI 没有音频指纹/识曲模型，这里走的是免费的替代路线——
//   1. 前端录 15 秒麦克风音频（16k 单声道 WAV）→ 后端用 Whisper 转成文字，即听到的歌词
//   2. 剥掉 Whisper 在歌声/伴奏上的典型幻觉（字幕署名、片尾订阅提示等）
//   3. 拿歌词去网易云「歌词搜索」，再用歌名搜索兜底，按名次加权合并成候选
//   4. 前端连续听最多 3 段，把各段候选累加投票，得分最高的就是识别结果
// 能力边界（实测）：转写出有效歌词时原曲基本都在前 3；纯音乐、前奏、和声少的片段
// 转不出歌词，这条路线就认不出来。

export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo'
// 录音与上传规格：16k 单声道 16 位 PCM，15 秒约 480KB。服务端只接受这一规格的 WAV
export const TARGET_SAMPLE_RATE = 16000
export const WINDOW_SEC = 15
export const MAX_WINDOWS = 3
// 服务端单段音频的时长/体积上限：再长也不会更准，只会多扣 neurons
export const MAX_RECOGNIZE_SEC = 20
export const MAX_RECOGNIZE_BYTES = TARGET_SAMPLE_RATE * 2 * MAX_RECOGNIZE_SEC
export const MIN_RECOGNIZE_SEC = 1
// 每日识别次数上限。Workers AI 免费额度为 10,000 neurons/天，一次 15 秒约消耗 11.7 neurons，
// 500 次约占六成：给账号的其它 Workers AI 用途留余量，也防止接口被刷光额度后产生费用
export const DEFAULT_DAILY_LIMIT = 500

// ---------- 转写文本处理 ----------

// 统计中文汉字数与英文词数（英文按至少 2 个字母的单词计，排除歌词里的单字母）
function countUnits(text) {
  const s = String(text || '')
  return {
    cjk: (s.match(/[\u4e00-\u9fff]/g) || []).length,
    words: (s.match(/[A-Za-z]{2,}/g) || []).length
  }
}

// 是否以英文为主：决定关键词的整理方式（英文要保留空格，中文要连成一串）
export function isEnglishText(text) {
  const { cjk, words } = countUnits(text)
  // 有 6 个及以上汉字就按中文处理：中文歌词里夹几句英文是常态，汉字部分才是搜索的主体
  if (cjk >= 6) return false
  // 中文一个字算一个单位，按「词数 × 2 > 字数」判定，避免歌词里夹一两个英文单词被误判成英文
  return words * 2 > cjk
}

// 频道片头/片尾的订阅提示类套话：出现即判定整段转写都是幻觉。
// 这类转写的前半句往往也是不成句的乱码（实测「前面就是 干闹 今天 明镜需要您的支持…」），
// 所以不是从触发词截断，而是整段丢弃——宁可这一段不出结果，也不能拿乱码去搜出错的歌
const OUTRO_RE = /(请不吝|点赞|订阅|转发|打赏|感谢观看|明镜(与点点|需要您的|新闻|电视|周刊|博客)|优优独播剧场|YoYo Television|Television Series|Amara\.org|thanks for watching|subscribe to|captioning (made|provided|funded)|brought to you by)/i

// 署名类幻觉：只删署名本身，后面的真实歌词保留（实测「作词 李宗盛 … 还像爱一个人眼睛不说谎」的后半句是真歌词）
const CREDIT_RULES = [
  // 制作署名：「作词 李宗盛」「作词曲 李宗盛」「作词 & 曲 李宗盛」「编曲：XXX」
  /(作词|作曲|词曲|编曲|原唱|监制)(曲|词)?(\s*[&＆与和]\s*(词|曲|作词|作曲))?\s*[:：]?\s*[\u4e00-\u9fff·]{2,8}/g,
  // 字幕署名：「字幕志愿者 李宗盛」「中文字幕志愿者」。连同后面的署名一起去掉：
  // 只删「字幕志愿者」会剩下人名，拿去搜索会认成别人的歌
  /[\u4e00-\u9fff]{0,4}字幕(志愿者|组|由)?\s*[\u4e00-\u9fff·]{0,10}/g,
  // 乐器/音效标注（前奏、间奏上常见）：「Zither Harp」「(piano music)」「[Music]」。
  // 不删的话会拿去搜出同名的歌（实测多出过一首叫 Zither Harp 的候选）
  /\b(zither harp|acoustic guitar)\b/gi,
  /\[[^\]\n]{0,40}\]/g,
  /\((music|piano|guitar|applause|instrumental|drum|beat|laugh|singing)[^)\n]{0,30}\)/gi
]

// 去掉转写文本里的幻觉片段，返回剩余文本
export function stripHallucinations(text) {
  const raw = String(text || '')
  if (OUTRO_RE.test(raw)) return ''
  let s = raw
  for (const re of CREDIT_RULES) s = s.replace(re, ' ')
  return s.replace(/\s+/g, ' ').trim()
}

// 去掉幻觉后剩下的内容是否够用来搜索（中文至少 6 个字，英文至少 4 个词）
export function isUsableTranscript(text) {
  const { cjk, words } = countUnits(stripHallucinations(text))
  return cjk >= 6 || words >= 4
}

// 由转写文本生成搜索关键词：full 给歌词搜索（整句更准），short 给歌名搜索与歌词搜不到时的兜底
export function buildKeywords(text) {
  const clean = stripHallucinations(text)
  if (!clean) return { full: '', short: '' }
  if (isEnglishText(clean)) {
    // 英文去掉标点、保留词间空格；撇号（don't）保留
    const words = clean.replace(/[^A-Za-z'\s]/g, ' ').split(/\s+/).filter(Boolean)
    return { full: words.slice(0, 16).join(' '), short: words.slice(0, 6).join(' ') }
  }
  // 中文去掉标点与空白连成一串；夹杂的英文单词也保留，歌词搜索允许中英混排
  const joined = clean.replace(/[^\u4e00-\u9fffA-Za-z]/g, '')
  return { full: joined.slice(0, 30), short: joined.slice(0, 10) }
}

// ---------- 候选计分 ----------

// 名次取最好的一次；-1 表示该榜单里没有这首歌
function bestRank(a, b) {
  if (a == null || a < 0) return b == null ? -1 : b
  if (b == null || b < 0) return a
  return Math.min(a, b)
}

// 候选去重键：同名同歌手视为同一首歌。网易云常把一首歌的多个版本作为多条记录返回，
// 标题和歌手完全一样，不去重的话候选列表里会连着出现三行相同的歌
function candidateKey(song) {
  return `${song.title || ''}|${song.artist || ''}`.replace(/\s+/g, '').toLowerCase()
}

// 把同一窗内的若干份「按相关度排序」的歌单合成候选：排第 n 的歌得 1/n 分，多份榜单分数相加。
// lists: [{ songs, rankKey }]，rankKey 为 lyricRank（歌词搜索）或 titleRank（歌名搜索）
export function rankCandidateLists(lists) {
  const map = new Map()
  for (const { songs, rankKey } of lists) {
    (Array.isArray(songs) ? songs : []).slice(0, 10).forEach((song, i) => {
      if (!song || song.id == null) return
      const key = candidateKey(song)
      const old = map.get(key)
      if (!old) {
        map.set(key, { song, score: 1 / (i + 1), lyricRank: -1, titleRank: -1, [rankKey]: i + 1 })
        return
      }
      // 同一份榜单里再次出现（同名同歌手的另一条记录）不重复计分，只认排得最靠前的那条
      if (old[rankKey] >= 0) return
      old.score += 1 / (i + 1)
      old[rankKey] = i + 1
    })
  }
  let list = [...map.values()]
  // 已经有歌词匹配的结果时，只靠歌名沾边的低名次结果基本是噪音，不再展示
  if (list.some(c => c.lyricRank > 0)) list = list.filter(c => c.lyricRank > 0 || c.titleRank === 1)
  return list.sort((a, b) => b.score - a.score).slice(0, 8)
}

// 把新一窗的候选并入累计结果：同一首歌得分累加、名次取最好的一次、出现段数 +1
export function mergeCandidates(prev, incoming) {
  const map = new Map()
  for (const c of prev || []) map.set(c.song.id, { ...c })
  for (const c of incoming || []) {
    if (!c?.song || c.song.id == null) continue
    const old = map.get(c.song.id)
    if (!old) {
      map.set(c.song.id, { ...c, score: Number(c.score) || 0, windows: 1 })
      continue
    }
    old.score += Number(c.score) || 0
    old.lyricRank = bestRank(old.lyricRank, c.lyricRank)
    old.titleRank = bestRank(old.titleRank, c.titleRank)
    old.windows = (old.windows || 1) + 1
  }
  return [...map.values()].sort((a, b) => b.score - a.score)
}

// 是否已经可以下结论，不必再听下一段。
// 单一来源排第一记 1 分：同一段里歌词搜索与歌名搜索都排第一（≥1.9 分）实测 18/18 正确，可以一段就停；
// 否则至少听满两段，且第一名分数够高、明显领先第二名才算确定
export function isConfident(list, windowIndex) {
  const top = list?.[0]
  if (!top) return false
  if (top.score >= 1.9) return true
  if (windowIndex < 2) return false
  const second = list[1]
  return top.score >= 1.5 && top.score >= (second ? second.score : 0) * 1.5
}

// 后端公共流程：转写文本 → 过滤幻觉 → 歌词搜索 + 歌名搜索 → 候选计分。
// searchLyrics / searchSongs 由两端各自注入（Worker 与 Node 复用同一个 netease service），
// 任一搜索失败或超时都按空结果处理，不会让整次识别失败
export async function matchCandidates(text, { searchLyrics, searchSongs }) {
  const clean = stripHallucinations(text)
  if (!isUsableTranscript(text)) return { text: clean, usable: false, candidates: [] }
  const keywords = buildKeywords(text)
  const safe = async (fn, arg) => {
    if (!arg) return []
    try {
      const r = await fn(arg)
      return Array.isArray(r) ? r : []
    } catch {
      return []
    }
  }
  const [lyricExact, titleList] = await Promise.all([
    safe(searchLyrics, keywords.full),
    safe(searchSongs, keywords.short || keywords.full)
  ])
  // 整句歌词搜不到（转写有错字时常发生）时，退回前 10 个字再搜一次
  const lyricList = lyricExact.length ? lyricExact : await safe(searchLyrics, keywords.short)
  const candidates = rankCandidateLists([
    { songs: lyricList, rankKey: 'lyricRank' },
    { songs: titleList, rankKey: 'titleRank' }
  ])
  return { text: clean, usable: true, candidates }
}

// ---------- WAV 编解码 ----------

// 把一段 Float32 采样（-1~1）编码成 16 位单声道 PCM WAV（前端分片上传用）
export function encodeWav(samples, sampleRate = TARGET_SAMPLE_RATE) {
  const n = samples.length
  const out = new Uint8Array(44 + n * 2)
  const view = new DataView(out.buffer)
  const write = (offset, s) => { for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i) }
  write(0, 'RIFF')
  view.setUint32(4, 36 + n * 2, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)          // fmt 块长度
  view.setUint16(20, 1, true)           // 编码格式 1 = PCM
  view.setUint16(22, 1, true)           // 单声道
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)           // 块对齐
  view.setUint16(34, 16, true)          // 位深
  write(36, 'data')
  view.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    // 负半轴与正半轴分别缩放，保证 ±1 都不会溢出 int16
    const x = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(x < 0 ? x * 32768 : x * 32767), true)
  }
  return out
}

// 线性插值降采样（浏览器不支持 16k AudioContext 时的兜底）。
// 降采样前没有做低通，8kHz 以上的高频会折叠进来一点噪，对语音识别影响很小
export function resampleLinear(samples, srcRate, dstRate = TARGET_SAMPLE_RATE) {
  if (srcRate === dstRate) return samples
  const n = Math.floor(samples.length * dstRate / srcRate)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const p = i * srcRate / dstRate
    const i0 = Math.floor(p)
    const i1 = Math.min(i0 + 1, samples.length - 1)
    out[i] = samples[i0] + (samples[i1] - samples[i0]) * (p - i0)
  }
  return out
}

// 校验上传的音频并解析规格：必须是 16 位单声道 PCM WAV，且时长在 [1, 20] 秒内。
// 返回 { ok, error, durationSec, sampleRate }
export function inspectWav(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])
  const bad = (error) => ({ ok: false, error })
  const minBytes = TARGET_SAMPLE_RATE * 2 * MIN_RECOGNIZE_SEC
  if (b.length < minBytes) return bad(`录音太短，至少需要 ${MIN_RECOGNIZE_SEC} 秒`)
  if (b.length > MAX_RECOGNIZE_BYTES) return bad(`录音过长，单段不能超过 ${MAX_RECOGNIZE_SEC} 秒`)
  const sig = (offset, s) => {
    for (let i = 0; i < s.length; i++) if (b[offset + i] !== s.charCodeAt(i)) return false
    return true
  }
  if (!sig(0, 'RIFF') || !sig(8, 'WAVE')) return bad('音频格式不支持，需要 WAV')
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let fmt = null
  let dataBytes = 0
  // 逐个遍历 RIFF 子块：fmt 在前 data 在后，但也可能有 list 等额外块，不能写死偏移
  for (let o = 12; o + 8 <= b.length;) {
    const size = view.getUint32(o + 4, true)
    if (sig(o, 'fmt ') && size >= 16) {
      fmt = {
        format: view.getUint16(o + 8, true),
        channels: view.getUint16(o + 10, true),
        sampleRate: view.getUint32(o + 12, true),
        bits: view.getUint16(o + 22, true)
      }
    }
    if (sig(o, 'data')) {
      dataBytes = Math.min(size, b.length - o - 8)
      break
    }
    o += 8 + size + (size & 1) // 子块按 2 字节对齐，奇数长度后面有一个填充字节
  }
  if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16) {
    return bad('音频需要 16 位单声道 PCM WAV')
  }
  if (!dataBytes || !fmt.sampleRate) return bad('音频数据为空')
  const durationSec = dataBytes / (fmt.sampleRate * 2)
  // 时长按 data 块的实际字节数算：请求体被截断时头部声称的长度并不可信
  if (durationSec < MIN_RECOGNIZE_SEC) return bad(`录音太短，至少需要 ${MIN_RECOGNIZE_SEC} 秒`)
  if (durationSec > MAX_RECOGNIZE_SEC) return bad(`录音过长，单段不能超过 ${MAX_RECOGNIZE_SEC} 秒`)
  return { ok: true, error: '', durationSec, sampleRate: fmt.sampleRate }
}

// 跨平台音源桥接（同曲换源）
//
// 背景（2026-11-30 实测）：
// - 酷狗 VIP：官方 playInfo 返回 privilege:10 / pay_type:3 / url:""，8 条第三方线路全部失效，
//   lx 音源回落到固定占位音频；匿名条件下拿不到完整版，只留 60 秒试听片段的 clip_hash。
// - 咪咕 VIP：官方 listen 接口只给「会员歌曲试听」提示（auditionsLength=60）且无音频地址，
//   HQ/SQ 要求登录，唯一第三方线路 source=migu 已下线返回 400。
//   平台内确实存在大量 PQ 免费的「同名版本」，但实测全是现场/节目/翻唱版，不是原版。
//
// 办法：用「歌名 + 歌手」在仍能解析 VIP 的平台（QQ音乐 / 网易云音乐 / 酷我音乐）
// 搜同一首歌。这三个平台的 VIP 歌曲本身已有可用解析链（QQ→xunhuisi、网易云→6 条线路、
// 酷我→nxinxz），因此桥接拿到的是原唱原版的完整官方 CDN 直链，而非试听片段。
// 实测「发如雪 / 告白气球 / 晴天」三首酷狗 VIP 歌均命中原版并取到直链。
//
// 严格匹配（宁可播不了，也不能播错歌）：
// - 歌名去掉括号修饰后必须完全相等；
// - 只接受无括号修饰的原版，排除伴奏/Live/翻唱/纯音乐/DJ/片段等衍生版本；
// - 歌手需为包含关系（含 "/" 多歌手时任一命中即可）；
// - 双方都有时长时偏差超过 40% 直接淘汰。
// 低于阈值不返回地址，由前端按「无法获取」提示，不静默换成别的歌。
//
// 本模块只依赖 axios（Worker/App 端由垫片提供）与各平台 service，
// 因此 Express / Cloudflare Worker / App 直连层三端可共用同一份逻辑。
import * as qqmusic from './qqmusic.js'
import * as netease from './netease.js'
import * as kuwo from './kuwo.js'
import { qqThirdPartyApis } from './hutao-qq.js'
import { kuwoThirdPartyApis } from './hutao-kuwo.js'
import { fetchWithFallback } from './thirdPartyApis.js'
import { isKnownPlaceholderUrl } from './lxAudioVerify.js'

const SEARCH_TIMEOUT_MS = 8000
const RESOLVE_TIMEOUT_MS = 7000
// 总预算 = 并行搜索上限(8s) + 并行候选解析上限(7s) 再留 3s 余量：
// 候选改为并行后总耗时等于「最慢的那个候选」，不再随候选数线性增长
const TOTAL_TIMEOUT_MS = 18000
const MIN_MATCH_SCORE = 80
const MAX_CANDIDATES = 6

// 衍生版本关键词：命中即淘汰。用 \b 限定 live / dj，避免误伤英文歌名中的子串
const DERIVED_PATTERN = /伴奏|纯音乐|降调|消音|remix|\bdj\b|片段|铃声|试听|demo|翻唱|cover|串烧|钢琴|吉他|\blive\b|现场/i

function stripBrackets(t) {
  return String(t || '').replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, '')
}

function normalizeTitle(t) {
  return stripBrackets(t)
    .replace(/[·・,，!！?？:：;；'"''《》<>_\-\s]/g, '')
    .toLowerCase()
}

function normalizeArtist(a) {
  return String(a || '').replace(/[\s\/、,，&·]/g, '').toLowerCase()
}

// 原版判定：歌名里不含任何括号修饰（Live / 伴奏 / 醇享版 等都带括号）
function isPlainTitle(t) {
  return !/[\(（\[【]/.test(String(t || ''))
}

function matchScore(target, candidate) {
  const tn = normalizeTitle(target.title)
  const cn = normalizeTitle(candidate.title)
  if (!tn || tn !== cn) return -1
  if (!isPlainTitle(candidate.title)) return -1
  if (DERIVED_PATTERN.test(String(candidate.title || ''))) return -1

  let score = 60
  const ta = normalizeArtist(target.artist)
  const ca = normalizeArtist(candidate.artist)
  if (ta && ca && (ta.includes(ca) || ca.includes(ta))) score += 25
  else if (ta && ca) score -= 25

  const td = Number(target.durationMs) || 0
  const cd = Number(candidate.durationMs) || 0
  if (td > 0 && cd > 0) {
    const diff = Math.abs(td - cd) / td
    score += diff <= 0.2 ? 10 : (diff > 0.4 ? -30 : 0)
  }
  return score
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout`)), ms))
  ])
}

// 启用跨平台桥接兜底的来源平台：这些平台匿名拿不到 VIP 完整版直链，改用别的平台同曲原版顶上。
// 服务端（Express / Worker）与 App 直连层三处都引用这一份，避免各自维护白名单漏改。
export const BRIDGE_PLATFORMS = ['酷狗音乐', '咪咕音乐', '网易云音乐']

// 各平台搜索结果 → 统一候选结构。字段与 server/routes/song.js 取链时使用的参数保持一致
const SEARCHERS = [
  {
    platform: 'QQ音乐',
    search: (kw) => qqmusic.searchSongs(kw, 15),
    map: (s) => ({
      platform: 'QQ音乐',
      title: s.title, artist: s.artist, durationMs: s.durationMs,
      mid: s.platformSongMid || s.platformId,
      mediaMid: s.platformMediaMid,
      id: s.platformId
    })
  },
  {
    platform: '网易云音乐',
    search: (kw) => netease.searchSongs(kw, 15),
    map: (s) => ({
      platform: '网易云音乐',
      title: s.title, artist: s.artist, durationMs: s.durationMs,
      id: s.platformId || s.id
    })
  },
  {
    platform: '酷我音乐',
    search: (kw) => kuwo.searchSongs(kw, 15),
    map: (s) => ({
      platform: '酷我音乐',
      title: s.title, artist: s.artist, durationMs: s.durationMs,
      id: s.platformId || s.id
    })
  }
]

// 按候选所属平台取链。桥接是最后兜底，统一按标准音质取，不承诺高音质/无损
async function resolveCandidate(c) {
  switch (c.platform) {
    case 'QQ音乐': {
      // QQ 官方 vkey 已对匿名请求风控，兜底在路由层；这里两条都显式走一遍
      const official = await qqmusic.getSongUrl(c.mid, c.mediaMid, 'standard').catch(() => null)
      if (official) return official
      const r = await fetchWithFallback(qqThirdPartyApis, c.mid, 'standard').catch(() => null)
      return r?.url || null
    }
    case '网易云音乐':
      // netease.getSongUrl 内部已含「官方失败 → 第三方线路」兜底
      return await netease.getSongUrl(c.id, 'standard').catch(() => null)
    case '酷我音乐': {
      const r = await fetchWithFallback(kuwoThirdPartyApis, c.id, 'standard').catch(() => null)
      return r?.url || null
    }
    default:
      return null
  }
}

/**
 * 用歌名 + 歌手在其他平台找同一首歌的可播放直链。
 * @param {object} p { title, artist, durationMs, platform }
 * @returns {Promise<string|null>} 真实可播放直链；匹配不达标或全部解析失败时返回 null
 */
export async function resolveViaSongBridge(p) {
  const title = String(p?.title || '').trim()
  if (!title) return null

  const target = {
    title,
    artist: String(p.artist || '').trim(),
    durationMs: Number(p.durationMs) || 0
  }
  // 搜索词去掉括号修饰（目标歌名可能带 "(Live)" 等），取第一个歌手避免多歌手串扰
  const keyword = `${stripBrackets(title).trim()} ${target.artist.split(/[\/、,，]/)[0].trim()}`.trim()

  try {
    return await withTimeout((async () => {
      // 桥接只在「换到别的平台」时才有意义：来源平台自己搜出来的同名歌多半还是 VIP
      // （网易云 VIP 歌在网易云里搜到的还是同一首 VIP），白白耗掉一次取链时间，
      // 所以先把来源平台从搜索列表里剔掉。
      const searchers = SEARCHERS.filter(s => s.platform !== p.platform)
      if (!searchers.length) return null
      // 多平台并行搜索；任一平台反爬失败（如酷我偶发 418）不影响其他平台
      const results = await Promise.allSettled(searchers.map(async (s) => {
        const list = await withTimeout(s.search(keyword), SEARCH_TIMEOUT_MS, `${s.platform} search`)
        return (list || []).map(s.map)
      }))
      const candidates = results
        .filter(r => r.status === 'fulfilled')
        .flatMap(r => r.value)
        .map(c => ({ c, score: matchScore(target, c) }))
        .filter(x => x.score >= MIN_MATCH_SCORE)
        .sort((a, b) => b.score - a.score)

      // 每个平台最多取 2 个高分候选，避免同一平台连挂时把配额耗光
      const perPlatform = new Map()
      for (const x of candidates) {
        const arr = perPlatform.get(x.c.platform) || []
        if (arr.length < 2) { arr.push(x.c); perPlatform.set(x.c.platform, arr) }
      }
      const shortlist = [...perPlatform.values()].flat().slice(0, MAX_CANDIDATES)
      if (!shortlist.length) {
        console.log(`[SongBridge] no strict match for "${title}" / ${target.artist}`)
        return null
      }

      // 短名单候选并行解析、按分数顺序取第一个成功的：
      // 原串行 for 时 QQ 候选要先等官方失败再逐条试第三方线路（单候选常 5~7s），
      // 排在后面的酷我候选明明 3~5s 就能出链，却常被 15s 总预算截断成「无法获取」跳歌。
      // 并行后总耗时≈最慢的一个候选（各自仍受 RESOLVE_TIMEOUT_MS 限制）。
      const attempts = shortlist.map(async (c) => {
        try {
          const url = await withTimeout(resolveCandidate(c), RESOLVE_TIMEOUT_MS, `${c.platform} resolve`)
          return (url && /^https?:\/\//i.test(url) && !isKnownPlaceholderUrl(url)) ? { c, url } : null
        } catch { return null }
      })
      // 不用 Promise.any：要保留 shortlist 的分数优先级（高分候选优先），所以等全部结束再按序挑
      const resolved = await Promise.all(attempts)
      for (const hit of resolved) {
        if (!hit) continue
        console.log(`[SongBridge] ${p.platform} VIP "${title}" -> ${hit.c.platform} "${hit.c.title}" / ${hit.c.artist}`)
        return hit.url
      }
      return null
    })(), TOTAL_TIMEOUT_MS, 'song bridge')
  } catch (e) {
    console.log(`[SongBridge] aborted: ${e.message}`)
    return null
  }
}

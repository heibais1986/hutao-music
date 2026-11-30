// thirdPartyApis.js - 薄壳文件，仅保留公共函数 + 从各 hutao-*.js 重新导出
// 各平台第三方 API 已拆分到独立文件，便于维护和扩展

import axios from 'axios'
import https from 'https'

// 公共请求头
const headers = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36'
}

// 判断一个播放地址是否是"网页链接"而非真实音频：
// 部分第三方 API（如 bugpk 失效后）会返回 music.163.com/song?id=xx 这类详情页地址，
// 它也是 http 开头，旧逻辑会误判为可用，导致前端拿到后无法播放（参考 index1.html 的可用性校验思路）
function isPlayableUrl(url) {
  if (!url || typeof url !== 'string' || !url.startsWith('http')) return false
  // 详情页/网页地址特征：命中任意一条就视为不可播放
  const badPatterns = [
    /music\.163\.com\/(?:song|#)/i,   // 网易云歌曲详情页
    /y\.qq\.com\/(?:n|v8)/i,          // QQ音乐详情页
    /\.html?(?:\?|$)/i                // 明确的 html 页面
  ]
  return !badPatterns.some(re => re.test(url))
}

// 尝试调用单个 API，返回 { url, lyric, ... } 或 null。
// timeoutMs 由线路自身声明（api.timeout），未声明时沿用 5 秒默认值：
// 主线路 xunhuisi 偶发响应 5~6 秒，若仍按 5 秒腰斩会被误判失败并降级到低音质线路。
// 参数：name - 线路名；fn - 请求函数；timeoutMs - 该线路允许的最长等待时间
async function tryApi(name, fn, timeoutMs = 5000) {
  try {
    const result = await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs))
    ])
    // 除 http 前缀外还要排除"网页链接"，避免把详情页地址当成播放地址返回
    if (result?.url && isPlayableUrl(result.url)) {
      return result
    }
    return null
  } catch {
    return null
  }
}

// 依次尝试多个 API，返回第一个成功的播放地址
// 参数：apis - API 数组，songId - 歌曲ID，quality - 音质档位
export async function fetchWithFallback(apis, songId, quality) {
  for (const api of apis) {
    const result = await tryApi(api.name, () => api.fetch(songId, quality), api.timeout)
    if (result) {
      console.log(`[ThirdParty] ${api.name} success for ${songId}`)
      return result
    }
  }
  return null
}

// 从各平台独立文件重新导出，保持向后兼容
export { neteaseThirdPartyApis } from './hutao-netease.js'
export { qqThirdPartyApis } from './hutao-qq.js'
export { miguThirdPartyApis } from './hutao-migu.js'
export { kuwoThirdPartyApis } from './hutao-kuwo.js'
export { kugouThirdPartyApis } from './hutao-kugou.js'
export { thirdPartySearchApis, searchWithThirdParty } from './hutao-search.js'

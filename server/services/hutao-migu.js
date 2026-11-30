// ==================== 咪咕音乐第三方 API ====================
// 【2026-11-30 实测结论】咪咕 VIP 歌曲匿名无法解析：
// - 官方 listen/v1.0 的 PQ 档虽返回 code=000000，但只有 dialogInfo
//   「版权方要求，该歌曲需开通白金会员后播放」与 60 秒试听标记，没有任何音频地址；
//   HQ/SQ 档直接返回「会员专属音质，请先登录」；
// - 此前唯一的 gdstudio 线路现已不支持 source=migu（返回 400
//   "Value of `source` is not supported."，换 mg/migu_music 等写法同样是 400/503），
//   继续保留只会让每次取链白白空等 5 秒。
// 因此这里保留一条不再发起请求的空线路作为扩展位，真实兜底交给 migu.js 的返回值
// 与搜索层对 VIP 歌曲的过滤（搜索/榜单/歌手页不展示无法播放的咪咕 VIP 歌曲）。
// 后续若出现可用解析源，按同样的 { name, fetch } 结构补进数组即可自动生效。
export const miguThirdPartyApis = [
  {
    name: 'migu-placeholder',
    fetch: async () => ({ url: null })
  }
]

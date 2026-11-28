// 平台榜单直连层：把 server/services 的各平台适配层直接打进 App 包，
// 在原生环境里绕过 Cloudflare Worker 直连各平台官方 API。
// 为什么：Worker 部署在 Cloudflare 上，部分地区/时段访问慢甚至不可达，
// 首页与榜单页会刷不出数据；CapacitorHttp 走原生 HTTP 完全不受 CORS 限制
// （见 src/shims/axios.js 的说明），榜单请求不再依赖自建服务端。
// 各平台适配层零改动复用：axios/https/crypto/vm 由 vite alias 指向 src/shims 垫片。
import * as netease from '../../server/services/netease.js'
import * as qqmusic from '../../server/services/qqmusic.js'
import * as bilibili from '../../server/services/bilibili.js'
import * as douyin from '../../server/services/douyin.js'
import * as qishui from '../../server/services/qishui.js'
import * as migu from '../../server/services/migu.js'
import * as kuwo from '../../server/services/kuwo.js'
import * as kugou from '../../server/services/kugou.js'

// 与 worker/src/index.js 的 chartServices 保持一致（键为前端传入的平台名）
const chartServices = {
  '网易云音乐': netease,
  'QQ音乐': qqmusic,
  'B站': bilibili,
  '抖音': douyin,
  '汽水音乐': qishui,
  '咪咕音乐': migu,
  '酷我音乐': kuwo,
  '酷狗音乐': kugou
}

// 直连平台 API 拉取榜单，返回结构与服务端 /api/charts 的 data 一致；
// 失败或无数据返回 null（调用方回退自建服务端）。
export async function fetchChartsDirect(platform, page) {
  const svc = chartServices[platform]
  if (!svc || typeof svc.getToplist !== 'function') return null
  try {
    return await svc.getToplist(page)
  } catch (e) {
    console.warn(`Direct fetch ${platform} charts failed:`, e.message)
    return null
  }
}

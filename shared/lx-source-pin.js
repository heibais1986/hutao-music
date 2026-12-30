// lx 音源脚本的固定版本（pin）：Worker / Node / App 三端共用同一份。
//
// 为什么固定：音源脚本最终以 new Function 在 Worker、Node 服务端和 App 的
// WebView 里执行，能触及 globalThis、fetch 与 localStorage（含登录 token）。
// 旧做法是每日自动跟随上游 main 分支（还经 gh-proxy 镜像），上游仓库或
// 镜像一旦被投毒，恶意脚本会在无人审查的情况下自动下发到所有用户。
// 现在只接受下面这个 commit 的脚本，且执行前必须校验 SHA-256 与固定值一致；
// 校验不通过一律不执行，回退到官方接口与第三方解析链。
//
// 升级音源的流程（人工审查后改这里，不要改回自动跟随）：
//   1. 通读上游新版脚本，确认无 eval、无异常网络请求、无数据外发；
//   2. 把 LX_PIN_COMMIT 改为新版所在 commit，LX_PIN_VERSION 改为其 @version；
//   3. 计算新版脚本的 SHA-256 填入 LX_PIN_SHA256（sha256sum latest.js）；
//   4. 部署 Worker 后，用带 LX_UPDATE_TOKEN 的 POST /api/lx-source/update
//      把 D1 里的脚本刷新为新固定版；App 端会在缓存过期后自动拉取新版，
//      旧缓存因哈希不匹配会被直接丢弃。

// 固定到的上游 commit（pdone/lx-music-source，qingliang/latest.js）
export const LX_PIN_COMMIT = '2ee726c40b49c9d713c52ef12d515fae15623d3c'
// 固定版脚本的 @version
export const LX_PIN_VERSION = '2.1.0'
// 固定版脚本全文的 SHA-256（hex 小写）
export const LX_PIN_SHA256 = 'f5d589c4ebe583800b25fe12e35dfd4f807f1758bfbea83054df4b9a4f95aa29'
// 固定版脚本的原始地址：按 commit 取文件，内容不可变；不再使用 gh-proxy 等镜像
export const LX_PIN_URL = `https://raw.githubusercontent.com/pdone/lx-music-source/${LX_PIN_COMMIT}/qingliang/latest.js`

// 计算文本的 SHA-256（hex 小写）。参数：text - 脚本文本；返回 Promise<string>。
// 依赖 Web Crypto：Worker / Node 20+ / Capacitor WebView（localhost 安全上下文）均可用；
// 不可用时抛错，调用方应据此拒绝执行脚本而不是跳过校验。
export async function sha256HexOfText(text) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('当前环境不支持 Web Crypto，无法校验音源脚本')
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(String(text)))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// 校验脚本文本是否正是固定版。参数：script - 待校验脚本文本；返回 Promise<boolean>。
export async function isPinnedLxScript(script) {
  if (typeof script !== 'string' || !script) return false
  try {
    return (await sha256HexOfText(script)) === LX_PIN_SHA256
  } catch {
    // 无法校验时按不通过处理：宁可不用音源，也不执行未经校验的远程代码
    return false
  }
}

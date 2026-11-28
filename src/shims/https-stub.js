// https 兼容垫片（App 打包时通过 vite alias 生效）。
// 背景：hutao-*.js 里 https 模块唯一用途是 new https.Agent({ rejectUnauthorized: false })
// 来忽略自签名证书。WebView/浏览器环境无法跳过证书校验，提供空 Agent 构造器
// 保证 `new https.Agent(...)` 表达式不抛异常；垫片版 axios 会忽略 httpsAgent 配置。
class Agent {
  constructor(_options) {}
}

export default { Agent }
export { Agent }

// https 兼容垫片（仅 Worker 打包时通过 wrangler alias 生效，Node 版不受影响）。
// 背景：hutao-*.js 里 https 模块唯一用途是 new https.Agent({ rejectUnauthorized: false })
// 来忽略自签名证书。Workers 平台的 fetch 无法（也不应）跳过证书校验，
// 这里提供空的 Agent 构造器保证 `new https.Agent(...)` 表达式不抛异常；
// 垫片版 axios 本身就会忽略 httpsAgent 配置项，行为等价于正常校验证书。
class Agent {
  constructor(_options) {}
}

export default { Agent }
export { Agent }

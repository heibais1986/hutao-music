// node:vm 兼容垫片（App 打包时通过 vite alias 生效）。
// server/services 里 node vm 的唯一用途是 kuwo.js 解析歌词页面内嵌的
// __NUXT__ 表达式：vm.createContext(sandbox) + vm.runInContext(`(${code})`, sandbox)。
// WebView 本身就是沙箱环境，直接用 Function 求值等价实现，无需真正沙箱隔离。
export default {
  createContext(sandbox) {
    return sandbox || {}
  },
  runInContext(code, _sandbox) {
    // __NUXT__ 是自包含的表达式（通常是 IIFE），Function 求值即可拿到结果
    return Function(`"use strict"; return (${code})`)()
  }
}

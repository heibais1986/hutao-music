// node:crypto 兼容垫片（App 打包时通过 vite alias 生效）。
// server/services 里 node crypto 的唯一用途是 bilibili.js 的
// crypto.createHash('md5').update(xxx).digest('hex')（wRid 签名），
// 用 js-md5 提供等价能力，避免在 App 包里引入完整的 Node crypto。
import md5 from 'js-md5'

export default {
  createHash(algo) {
    const name = String(algo || '').toLowerCase()
    if (name !== 'md5') throw new Error(`crypto shim only supports md5, got ${algo}`)
    let input = ''
    return {
      update(data) {
        input += typeof data === 'string' ? data : ''
        return this
      },
      digest(_format) {
        return md5(input)
      }
    }
  }
}

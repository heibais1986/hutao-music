// 登录/注册限流的同构核心：Node 与 Worker 共用。
//
// 实现是进程内滑动窗口计数：Node 单进程下准确；Worker 多 isolate 时
// 每个 isolate 独立计数，实际阈值会被 isolate 数放大——它能挡住单点
// 高频爆破，但挡不住分布式撞库。生产 Worker 建议再叠加 Cloudflare
// 控制台的 Rate Limiting 规则（对 /api/auth/* 按 IP 限流），两者互补。
//
// 计数键由调用方拼装（登录用 IP+用户名，注册用 IP），本模块只管窗口。

const MAX_KEYS = 10000 // 键数上限：防止攻击者用海量随机用户名把内存撑爆

/**
 * 创建限流器。参数：windowMs - 窗口毫秒；max - 窗口内允许的最大次数。
 * 返回 { check, hit, reset }：
 * - check(key)：是否已超限，返回 { limited, retryAfterSec }
 * - hit(key)：记一次（登录只在失败时记，成功用 reset 清除）
 * - reset(key)：清除计数（登录成功后调用，避免正常用户被历史失败误伤）
 */
export function createRateLimiter({ windowMs, max }) {
  const buckets = new Map() // key -> 窗口内的时间戳数组

  function prune(key, now) {
    const arr = buckets.get(key)
    if (!arr) return []
    const kept = arr.filter(t => now - t < windowMs)
    if (kept.length) buckets.set(key, kept)
    else buckets.delete(key)
    return kept
  }

  return {
    check(key) {
      const now = Date.now()
      const arr = prune(key, now)
      if (arr.length < max) return { limited: false, retryAfterSec: 0 }
      // 最早一次记录滑出窗口的时刻即为可重试时刻
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000))
      return { limited: true, retryAfterSec }
    },
    hit(key) {
      const now = Date.now()
      const arr = prune(key, now)
      arr.push(now)
      buckets.set(key, arr)
      // 超过键数上限时清掉最旧的一批（Map 按插入顺序，删头部即可）
      if (buckets.size > MAX_KEYS) {
        for (const k of buckets.keys()) {
          buckets.delete(k)
          if (buckets.size <= MAX_KEYS) break
        }
      }
    },
    reset(key) {
      buckets.delete(key)
    }
  }
}

// 登录失败限流：同一 IP+用户名 15 分钟内失败 10 次后锁定至窗口滑出。
// 阈值给足正常用户输错密码的余量，又能把在线爆破速度压到无意义。
export const LOGIN_LIMIT = { windowMs: 15 * 60 * 1000, max: 10 }
// 注册限流：同一 IP 每小时最多注册 5 个账号，防批量注册刷云端配额
export const REGISTER_LIMIT = { windowMs: 60 * 60 * 1000, max: 5 }

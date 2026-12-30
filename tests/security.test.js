// P0 安全修复的回归测试：lx 固定版校验、代理白名单、音频签名、限流、日志脱敏。
// 这批断言对应 AGENTS.md「安全」一节的硬性约定——改回旧行为时这里必须先红。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isPinnedLxScript, sha256HexOfText, LX_PIN_URL, LX_PIN_COMMIT } from '../shared/lx-source-pin.js'
import {
  validateProxyUrl, fetchProxyTarget, allowedProxyContentType, parseExtraHosts
} from '../shared/proxy-core.js'
import { signAudioUrl, verifyAudioSignature, parseAudioQuota } from '../shared/audio-signing.js'
import { createRateLimiter } from '../shared/rate-limit.js'
import { maskIp, sanitizeLogPath } from '../shared/access-log-core.js'

test('lx 音源固定到 commit 且哈希校验拒绝任何篡改', async () => {
  // 地址必须按 commit 取文件，不能跟随 main 分支或镜像
  assert.ok(LX_PIN_URL.includes(LX_PIN_COMMIT))
  assert.ok(!LX_PIN_URL.includes('/main/'))
  assert.ok(!LX_PIN_URL.includes('gh-proxy'))
  // 非固定版内容一律拒绝（空、伪造、特征齐全但哈希不对）
  assert.equal(await isPinnedLxScript(''), false)
  assert.equal(await isPinnedLxScript('globalThis.lx EVENT_NAMES musicUrl'), false)
  // 哈希函数本身用已知向量验证，避免实现写错导致永远拒绝/永远通过
  assert.equal(
    await sha256HexOfText('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  )
})

test('代理只放行已知平台 CDN，仿冒后缀与内网被拒', () => {
  for (const good of [
    'https://i0.hdslb.com/bfs/archive/x.jpg',
    '//i0.hdslb.com/bfs/archive/x.jpg',
    'https://m701.music.126.net/a/b.mp3',
    'https://isure.stream.qqmusic.qq.com/x.m4a'
  ]) assert.equal(validateProxyUrl(good).error, '', good)
  for (const bad of [
    'https://evil.example.com/x.mp3',
    'https://hdslb.com.evil.com/x.jpg',
    'https://127.0.0.1/admin',
    'https://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd'
  ]) assert.notEqual(validateProxyUrl(bad).error, '', bad)
  // 临时放行通道：PROXY_EXTRA_HOSTS 指定的后缀可用
  assert.equal(
    validateProxyUrl('https://cdn.example.com/x.mp3', parseExtraHosts('example.com')).error, ''
  )
})

test('代理重定向逐跳复检，302 跳内网被拦；体积上限生效', async (t) => {
  const realFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = realFetch })
  globalThis.fetch = async () => new Response(null, {
    status: 302, headers: { location: 'https://127.0.0.1/admin' }
  })
  await assert.rejects(() => fetchProxyTarget('https://i0.hdslb.com/x.jpg'))
  globalThis.fetch = async () => new Response('x', {
    status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '999999999' }
  })
  await assert.rejects(
    () => fetchProxyTarget('https://i0.hdslb.com/x.jpg', { maxBytes: 1024 }),
    /体积上限/
  )
})

test('代理 Content-Type 只放行图片/音频', () => {
  assert.equal(allowedProxyContentType('image', 'image/jpeg'), 'image/jpeg')
  assert.equal(allowedProxyContentType('image', 'text/html'), '')
  assert.equal(allowedProxyContentType('audio', 'audio/mpeg'), 'audio/mpeg')
  assert.equal(allowedProxyContentType('audio', 'text/html; charset=utf-8'), '')
})

test('云端音频签名：正版通过，换密钥/换 key/过期/未配密钥全拒', async () => {
  const key = 'a'.repeat(32)
  const { url } = await signAudioUrl('secret1', key, 3600)
  const u = new URL(url, 'http://x')
  const exp = u.searchParams.get('exp')
  const sig = u.searchParams.get('sig')
  assert.equal(await verifyAudioSignature('secret1', key, exp, sig), true)
  assert.equal(await verifyAudioSignature('secret2', key, exp, sig), false)
  assert.equal(await verifyAudioSignature('secret1', 'b'.repeat(32), exp, sig), false)
  assert.equal(await verifyAudioSignature('', key, exp, sig), false)
  const past = new URL((await signAudioUrl('secret1', key, -10)).url, 'http://x')
  assert.equal(
    await verifyAudioSignature('secret1', key, past.searchParams.get('exp'), past.searchParams.get('sig')),
    false
  )
  // 未配密钥时签发必须抛错（fail closed），不能退回无签名直链
  await assert.rejects(() => signAudioUrl('', key))
  assert.equal(parseAudioQuota(''), 2 * 1024 ** 3)
  assert.equal(parseAudioQuota('0'), 0)
})

test('限流滑动窗口：超限拒绝、reset 清除', () => {
  const lim = createRateLimiter({ windowMs: 60000, max: 3 })
  for (let i = 0; i < 3; i++) {
    assert.equal(lim.check('k').limited, false)
    lim.hit('k')
  }
  assert.equal(lim.check('k').limited, true)
  assert.ok(lim.check('k').retryAfterSec > 0)
  lim.reset('k')
  assert.equal(lim.check('k').limited, false)
})

test('访问日志脱敏：IP 打码到网段，路径动态段归一化', () => {
  assert.equal(maskIp('1.2.3.4'), '1.2.3.0')
  assert.equal(maskIp('::ffff:8.8.8.8'), '8.8.8.0')
  assert.equal(maskIp('2001:db8:85a3:8d3:1319:8a2e:370:7348'), '2001:db8:85a3::')
  assert.equal(sanitizeLogPath('/api/audio/' + 'a'.repeat(32)), '/api/audio/:key')
  assert.equal(sanitizeLogPath('/api/search'), '/api/search')
})

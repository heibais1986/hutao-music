// shared/ 同构核心的单元测试：账号、音频校验、识曲文本处理。
// 这些模块同时跑在 Node、Worker 与 App 三端，行为一旦漂移三端一起出问题，
// 因此优先在这里锁死契约。运行：npm test（node --test，零额外依赖）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  hashPassword, verifyPassword, validateUsername, validatePassword,
  normalizeUsername, sanitizeRecords, mergeRecords, visibleSongs
} from '../shared/account-core.js'
import {
  validateSourceUrl, parseRangeHeader, contentRangeValue,
  resolveAudioType, sanitizeCacheRequest, normalizeAudioQuality
} from '../shared/audio-core.js'
import {
  stripHallucinations, isUsableTranscript, buildKeywords, inspectWav, encodeWav
} from '../shared/recognize-core.js'

test('密码哈希可验证且错误密码被拒绝', async () => {
  const stored = await hashPassword('secret123')
  assert.equal(await verifyPassword('secret123', stored), true)
  assert.equal(await verifyPassword('secret124', stored), false)
  // 存储格式损坏时不能抛错或误判通过（登录端靠它做等量运算防枚举）
  assert.equal(await verifyPassword('secret123', 'garbage'), false)
})

test('用户名与密码校验规则', () => {
  // 用户名大小写不敏感：规范化统一小写（注册 Alice 后 alice/ALICE 都能登录）
  assert.equal(normalizeUsername('  Alice '), 'alice')
  assert.equal(normalizeUsername('ALICE'), normalizeUsername('alice'))
  assert.equal(validateUsername('alice'), null)
  assert.notEqual(validateUsername('ab'), null)
  assert.notEqual(validateUsername('a b c'), null)
  assert.equal(validatePassword('123456'), null)
  assert.notEqual(validatePassword('12345'), null)
})

test('收藏记录清洗：丢弃畸形记录并按 id 去重', () => {
  const records = sanitizeRecords([
    { id: '1', song: { id: '1', title: 'a' }, ts: 100, deleted: false },
    { id: '1', song: { id: '1', title: 'dup' }, ts: 200, deleted: false },
    { id: '', song: {}, ts: 100 },
    { id: '2', song: null, ts: 100, deleted: false },
    { id: '3', song: null, ts: 300, deleted: true },
    null, 'junk'
  ])
  assert.deepEqual(records.map(r => r.id), ['1', '3'])
})

test('收藏 LWW 合并：后写获胜、墓碑不复活、cloudAudio 标记继承', () => {
  const local = [
    { id: '1', song: { id: '1', cloudAudio: { key: 'k'.repeat(32) } }, ts: 100, deleted: false },
    { id: '2', song: { id: '2' }, ts: 100, deleted: false }
  ]
  const remote = [
    // 同 ts 远端胜出但不带 cloudAudio：标记应从本地继承，不能被冲掉
    { id: '1', song: { id: '1' }, ts: 100, deleted: false },
    // 更新的墓碑：歌曲 2 已在另一台设备取消收藏
    { id: '2', song: null, ts: 200, deleted: true }
  ]
  const merged = mergeRecords(local, remote)
  const visible = visibleSongs(merged)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].cloudAudio.key, 'k'.repeat(32))
})

test('源地址 SSRF 校验：内网与元数据地址一律拒绝', () => {
  for (const bad of [
    'http://127.0.0.1/admin',
    'http://10.0.0.5/x.mp3',
    'http://192.168.1.1/x.mp3',
    'http://172.16.0.1/x.mp3',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/x.mp3',
    'file:///etc/passwd',
    'https://user:pass@example.com/x.mp3',
    'not-a-url'
  ]) {
    assert.notEqual(validateSourceUrl(bad).error, '', bad)
  }
  assert.equal(validateSourceUrl('https://m701.music.126.net/a/b.mp3').error, '')
})

test('Range 头解析三种形式与非法值', () => {
  assert.deepEqual(parseRangeHeader('bytes=100-499', 1000), { start: 100, end: 499, length: 400 })
  assert.deepEqual(parseRangeHeader('bytes=900-', 1000), { start: 900, end: 999, length: 100 })
  assert.deepEqual(parseRangeHeader('bytes=-500', 1000), { start: 500, end: 999, length: 500 })
  assert.equal(parseRangeHeader('', 1000), null)
  assert.equal(parseRangeHeader('bytes=1000-', 1000), 'invalid')
  assert.equal(parseRangeHeader('items=0-10', 1000), 'invalid')
  assert.equal(contentRangeValue(0, 99, 1000), 'bytes 0-99/1000')
})

test('音频类型以文件头魔数为准，错误页被拒绝', () => {
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00])
  assert.equal(resolveAudioType(mp3, 'application/x-www-form-urlencoded').contentType, 'audio/mpeg')
  const html = new TextEncoder().encode('<!DOCTYPE html><html>error</html>')
  assert.notEqual(resolveAudioType(html, 'text/html').error, undefined)
})

test('缓存请求规范化与音质归一化', () => {
  assert.equal(normalizeAudioQuality('lossless'), 'lossless')
  assert.equal(normalizeAudioQuality('bogus'), 'standard')
  assert.notEqual(sanitizeCacheRequest({}).error, undefined)
  const okReq = sanitizeCacheRequest({ songId: '1', sourceUrl: 'https://x/y.mp3', quality: 'high' })
  assert.equal(okReq.error, undefined)
  assert.equal(okReq.quality, 'high')
})

test('识曲文本：幻觉清理与可用性判定', () => {
  assert.equal(isUsableTranscript(''), false)
  // 片尾套话出现即整段判定为幻觉丢弃
  assert.equal(stripHallucinations('感谢观看 晴天故事的小黄花'), '')
  assert.equal(isUsableTranscript('晴天 故事的小黄花'), true)
  // 署名类幻觉只删署名，真实歌词保留
  assert.ok(!stripHallucinations('作词 李宗盛 还像爱一个人').includes('李宗盛'))
  assert.ok(buildKeywords('晴天 故事的小黄花').full.length > 0)
})

test('WAV 编码与检查往返一致', () => {
  const samples = new Float32Array(16000).fill(0.1)
  const wav = encodeWav(samples, 16000)
  const info = inspectWav(wav)
  assert.equal(info.sampleRate, 16000)
  assert.ok(Math.abs(info.durationSec - 1) < 0.01)
})

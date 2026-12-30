// Node 服务端冒烟测试：真实启动 server/index.js，走一遍账号与云端音频的关键路径。
// 覆盖 P0 第二批的集成行为（登录限流、签名读取、取消收藏清理），
// 单测覆盖不到的路由装配问题（如重复注册、中间件顺序）也靠它兜底。
// 注意：会往 server/data 写测试账号与副本（该目录已 gitignore），结束后自清理副本文件。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 20000 + Math.floor(Math.random() * 20000)
const BASE = `http://127.0.0.1:${PORT}`
const USERNAME = `smoke_${Date.now().toString(36)}`
const AUDIO_KEY = 'c'.repeat(32)

let server
let token = ''
let userId = ''

async function call(method, path, body, auth = '') {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

before(async () => {
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      AUDIO_SIGNING_SECRET: 'smoke-test-secret',
      AUDIO_QUOTA_BYTES: '1048576'
    },
    stdio: 'ignore'
  })
  // 等健康检查就绪（最多约 10 秒），避免固定 sleep 在慢机器上误报
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`)
      if (res.ok) return
    } catch { /* 服务还没起来 */ }
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error('服务端未能在预期时间内启动')
})

after(() => {
  server?.kill()
  // 清理种下的副本文件与元数据条目，测试账号留在本地 data 里无害（已 gitignore）
  const audioFile = resolve(ROOT, 'server/data/audio', AUDIO_KEY)
  if (existsSync(audioFile)) rmSync(audioFile)
  const metaFile = resolve(ROOT, 'server/data/audio-files.json')
  if (existsSync(metaFile)) {
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    delete meta.files?.[AUDIO_KEY]
    writeFileSync(metaFile, JSON.stringify(meta), 'utf8')
  }
})

test('注册并登录', async () => {
  const reg = await call('POST', '/api/auth/register', { username: USERNAME, password: 'secret123' })
  assert.equal(reg.status, 200)
  token = reg.data.data.token
  userId = reg.data.data.user.id
  assert.ok(token && userId)
})

test('用户名大小写不敏感：换大小写可登录、不能重复注册', async () => {
  const upper = USERNAME.toUpperCase()
  const login = await call('POST', '/api/auth/login', { username: upper, password: 'secret123' })
  assert.equal(login.status, 200)
  assert.equal(login.data.data.user.id, userId)
  const dup = await call('POST', '/api/auth/register', { username: upper, password: 'other-pass' })
  assert.equal(dup.status, 409)
})

test('登录失败限流：10 次失败后 429，正确密码也被锁', async () => {
  const codes = []
  for (let i = 0; i < 11; i++) {
    codes.push((await call('POST', '/api/auth/login', { username: USERNAME, password: 'wrong-pass' })).status)
  }
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401))
  assert.equal(codes[10], 429)
  const locked = await call('POST', '/api/auth/login', { username: USERNAME, password: 'secret123' })
  assert.equal(locked.status, 429)
})

test('云端音频：无签名 403、现签可读、篡改 403、取消收藏后删除', async () => {
  // 直接种一份副本（绕过源站抓取），只验证读取侧的签名与清理逻辑
  const audioDir = resolve(ROOT, 'server/data/audio')
  mkdirSync(audioDir, { recursive: true })
  writeFileSync(resolve(audioDir, AUDIO_KEY), Buffer.concat([Buffer.from('ID3'), Buffer.alloc(5000)]))
  const metaFile = resolve(ROOT, 'server/data/audio-files.json')
  const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : { files: {} }
  meta.files[AUDIO_KEY] = {
    audioKey: AUDIO_KEY, userId, songId: 'smoke-song', platform: 'test',
    quality: 'standard', title: 't', artist: 'a', fileName: 't.mp3',
    contentType: 'audio/mpeg', size: 5003, createdAt: new Date().toISOString()
  }
  writeFileSync(metaFile, JSON.stringify(meta), 'utf8')

  assert.equal((await fetch(`${BASE}/api/audio/${AUDIO_KEY}`)).status, 403)
  const sign = await call('POST', '/api/audio/sign', { key: AUDIO_KEY }, token)
  assert.equal(sign.status, 200)
  const signedRes = await fetch(BASE + sign.data.data.url)
  assert.equal(signedRes.status, 200)
  assert.match(signedRes.headers.get('cache-control') || '', /private/)
  await signedRes.arrayBuffer()
  const tampered = sign.data.data.url.slice(0, -1) + (sign.data.data.url.endsWith('0') ? '1' : '0')
  assert.equal((await fetch(BASE + tampered)).status, 403)

  const status = await call('GET', '/api/audio/status', undefined, token)
  assert.equal(status.data.data.quotaBytes, 1048576)

  // 取消收藏同步后副本应被删除
  const sync = await call('PUT', '/api/favorites', {
    records: [{ id: 'smoke-song', song: null, ts: Date.now() + 1000, deleted: true }]
  }, token)
  assert.equal(sync.status, 200)
  assert.equal(existsSync(resolve(audioDir, AUDIO_KEY)), false)
})

test('代理拒绝白名单外域名与元数据地址', async () => {
  const evil = await fetch(`${BASE}/api/proxy/audio?url=${encodeURIComponent('https://evil.example.com/x.mp3')}`)
  assert.equal(evil.status, 403)
  const meta = await fetch(`${BASE}/api/proxy/image?url=${encodeURIComponent('https://169.254.169.254/latest')}`)
  assert.equal(meta.status, 403)
})

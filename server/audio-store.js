// Node/Express 端云端音频副本存储：元数据 JSON 原子写 + 二进制文件落盘。
// 目录 server/data/ 已由 docker-compose 的 ./server/data 卷挂载，
// 容器重建不会丢音频；.gitignore 已忽略整个 server/data，音频不会入库。
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync,
  createReadStream, statSync, unlinkSync
} from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'data')
const AUDIO_DIR = resolve(DATA_DIR, 'audio')
const META_FILE = resolve(DATA_DIR, 'audio-files.json')

function empty() {
  return { files: {} }
}

function read() {
  try {
    if (!existsSync(META_FILE)) return empty()
    let text = readFileSync(META_FILE, 'utf8')
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
    const raw = JSON.parse(text)
    return { files: raw.files && typeof raw.files === 'object' ? raw.files : {} }
  } catch {
    // 元数据损坏时返回空结构，后续写入重建，不让整个服务起不来
    return empty()
  }
}

function write(data) {
  mkdirSync(DATA_DIR, { recursive: true })
  const tmp = `${META_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(data), 'utf8')
  renameSync(tmp, META_FILE)
}

export function findByUserSong(userId, songId, quality) {
  const { files } = read()
  return Object.values(files).find(
    f => f.userId === userId && f.songId === songId && f.quality === quality
  ) || null
}

export function findByKey(key) {
  return read().files[key] || null
}

export function upsert(meta) {
  const data = read()
  // 并发缓存同一首歌时保留先写入的 key，避免同一首歌产生两份文件
  const dup = Object.values(data.files).find(
    f => f.userId === meta.userId && f.songId === meta.songId
      && f.quality === meta.quality && f.audioKey !== meta.audioKey
  )
  if (dup) return dup
  data.files[meta.audioKey] = meta
  write(data)
  return meta
}

export function removeByKey(key) {
  const data = read()
  if (!data.files[key]) return
  delete data.files[key]
  write(data)
  try { unlinkSync(audioPath(key)) } catch { /* 文件可能已被清理 */ }
}

export function statusFor(userId) {
  const list = Object.values(read().files).filter(f => f.userId === userId)
  return { count: list.length, bytes: list.reduce((n, f) => n + (Number(f.size) || 0), 0) }
}

export function audioPath(key) {
  return resolve(AUDIO_DIR, key)
}

export function writeAudio(key, bytes) {
  mkdirSync(AUDIO_DIR, { recursive: true })
  const target = audioPath(key)
  const tmp = `${target}.tmp`
  writeFileSync(tmp, bytes)
  renameSync(tmp, target)
}

export function hasAudio(key) {
  return existsSync(audioPath(key))
}

export function audioSize(key) {
  try { return statSync(audioPath(key)).size } catch { return 0 }
}

export function openAudioRange(key, start, end) {
  return createReadStream(audioPath(key), { start, end })
}

// 删除某用户指定歌曲的全部副本（取消收藏后清理，避免循环收藏刷满磁盘）。
// 参数：userId - 用户 id；songIds - 已取消收藏的歌曲 id 数组；返回删除份数
export function removeByUserSongs(userId, songIds) {
  const ids = new Set((songIds || []).map(String))
  if (!ids.size) return 0
  const data = read()
  let removed = 0
  for (const [key, f] of Object.entries(data.files)) {
    if (f.userId !== userId || !ids.has(String(f.songId))) continue
    delete data.files[key]
    try { unlinkSync(audioPath(key)) } catch { /* 文件可能已被清理 */ }
    removed++
  }
  if (removed) write(data)
  return removed
}

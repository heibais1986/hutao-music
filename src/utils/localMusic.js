// 本地音乐工具：歌曲下载、本地播放地址解析、删除与体积格式化。
// APK（Capacitor）：音频写入系统「文档/胡桃音悦」目录，用户可在文件管理器看到真实文件；
// 网页版：音频 blob 存入 IndexedDB 供应用内离线播放，同时触发浏览器下载留一份文件。
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { getSongUrl, toAbsolute } from '../services/api'
import { cloudAudioFor, cloudAudioUrl } from '../services/audioCache'
import {
  addDownloadRecord, addDownloadRecordWithBlob, getDownloadRecord, removeDownloadRecord
} from './storage'

// APK 下载目录（系统文档目录下的子文件夹），播放时按同一相对路径取回
const DOWNLOAD_DIR = '胡桃音悦'

export function isNativeApp() {
  return Capacitor.isNativePlatform()
}

// 平台判定：iOS 上下载的文件落在 App 自己的「文稿」目录（开启文件共享后可在「文件」App 里看到），
// Android 上落在系统文档目录。文案提示要按平台区分，否则会对着 iOS 用户说「文件管理器」。
export function isIOS() {
  return Capacitor.getPlatform() === 'ios'
}

// 文件名清洗：去掉 Windows/Android 非法字符，限长避免路径溢出
function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 80) || '未知'
}

// 按 MIME 推断扩展名，未知类型按 mp3 处理（后端默认输出 mp3）
function extFromType(type) {
  const t = String(type || '')
  if (t.includes('mpeg')) return '.mp3'
  if (t.includes('mp4')) return '.m4a'
  if (t.includes('aac')) return '.aac'
  if (t.includes('flac')) return '.flac'
  if (t.includes('ogg')) return '.ogg'
  if (t.includes('wav')) return '.wav'
  if (t.includes('webm')) return '.webm'
  return '.mp3'
}

// 取音频源地址：已收藏并固化到服务器的歌曲优先用副本（源链接失效也能下载）；
// 其余走自带直链或向后端取址，直链优先、同源代理兜底
async function resolveAudioSource(song, quality) {
  const cloud = cloudAudioFor(song, quality || 'standard')
  if (cloud) return { url: cloudAudioUrl(cloud), fallback: '' }
  const embedded = toAbsolute(song.audioUrl || song.sourceUrl || '')
  if (embedded) return { url: embedded, fallback: '' }
  const res = await getSongUrl(song, quality || 'standard')
  const url = res.directUrl || res.url
  if (!url) throw new Error('无法获取播放地址')
  const fallback = res.directUrl && res.url && res.url !== res.directUrl ? res.url : ''
  return { url, fallback }
}

// 下载音频为 Blob：主地址失败（过期/防盗链）时回退同源代理再试一次
async function fetchAudioBlob(song, quality) {
  const { url, fallback } = await resolveAudioSource(song, quality)
  let res
  try {
    res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  } catch (e) {
    if (!fallback) throw e
    res = await fetch(fallback)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  }
  const blob = await res.blob()
  // 空响应/错误页（如返回 JSON 的 403 页）不能当音频保存
  if (!blob.size || blob.type.includes('json') || blob.type.includes('html')) {
    throw new Error('音频内容无效')
  }
  return blob
}

// Blob 转 base64（Capacitor Filesystem.writeFile 的数据格式）
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// Android 旧系统（≤10）写公共文档目录需要存储权限；新系统 scoped storage 自动放行
async function ensureWritePermission() {
  try {
    const perm = await Filesystem.checkPermissions()
    if (perm.publicStorage !== 'granted') await Filesystem.requestPermissions()
  } catch { /* 权限接口不可用时直接尝试写入，失败再报错 */ }
}

// 入库前剥离本地播放标记，保证记录里是"原始歌曲"，下次播放重新解析本地地址
function plainSong(song) {
  const { local, localPath, ...rest } = song
  return JSON.parse(JSON.stringify(rest))
}

// 下载歌曲到本地。返回 { fileName, size }；失败抛错由调用方提示。
export async function downloadSongToLocal(song, quality = 'standard') {
  if (!song || song.id == null) throw new Error('歌曲信息缺失')
  const blob = await fetchAudioBlob(song, quality)
  const fileName = `${safeName(song.title)} - ${safeName(song.artist)}${extFromType(blob.type)}`
  const base = { id: song.id, song: plainSong(song), ts: Date.now(), size: blob.size, fileName }

  if (isNativeApp()) {
    await ensureWritePermission()
    const filePath = `${DOWNLOAD_DIR}/${fileName}`
    const data = await blobToBase64(blob)
    await Filesystem.writeFile({ path: filePath, data, directory: Directory.Documents, recursive: true })
    await addDownloadRecord({ ...base, filePath })
  } else {
    // 网页版：blob 入库供应用内播放，同时触发浏览器下载让用户拿到文件
    await addDownloadRecordWithBlob({ ...base, filePath: '', blob })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(a.href)
  }
  return { fileName, size: blob.size }
}

// 解析本地歌曲的可播放地址：APK 走 Capacitor 文件服务，网页版从 IndexedDB 取 blob。
// 返回空串表示文件已不存在（被用户手动删除等），调用方按播放失败处理。
export async function resolveLocalPlayUrl(song) {
  try {
    if (isNativeApp()) {
      if (!song.localPath) return ''
      const { uri } = await Filesystem.getUri({ directory: Directory.Documents, path: song.localPath })
      return Capacitor.convertFileSrc(uri)
    }
    const rec = await getDownloadRecord(song.id)
    if (rec && rec.blob) return URL.createObjectURL(rec.blob)
    return ''
  } catch {
    return ''
  }
}

// 删除本地歌曲：APK 同时删除磁盘文件，再移除下载记录
export async function deleteLocalSong(meta) {
  if (isNativeApp() && meta.filePath) {
    try {
      await Filesystem.deleteFile({ directory: Directory.Documents, path: meta.filePath })
    } catch { /* 文件可能已被手动删除，忽略后继续清记录 */ }
  }
  await removeDownloadRecord(meta.id)
}

// 体积格式化：列表展示用
export function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}